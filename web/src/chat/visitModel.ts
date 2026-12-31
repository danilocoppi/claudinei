import { eventPositions, type StoredTarget } from '../../../shared/history-target'
import type { ChatItem, ClaudeEvent, SearchHit } from '../types'
import { applyEventInto } from './applyEvent'
import { groupActions, type ChatNode } from './grouping'
import { dayLines } from './times'
import { nodeKey } from './nodes'
import { keyPos } from './reconcile'

type Omission = { pos: number; bytes: number; partial?: boolean }
export interface VisitPage {
  status: 'ok'
  generation: string
  engineSessionId: string
  unit: 'byte' | 'index'
  direct: boolean
  events: (ClaudeEvent & { pos: number })[]
  target?: StoredTarget
  previous: number | null
  next: number | null
  incomplete?: boolean
  reason?: string
  omittedLines?: Omission[]
  omitted?: { pos: number; count: number }
  excerpt?: string
}
export type WindowReply = VisitPage | {
  status: 'stale' | 'invalid' | 'empty' | 'ambiguous' | 'unavailable'
  reason: string
}
export type VisitRow =
  | { kind: 'message'; key: string; pos: number; node: ChatNode; day?: number }
  | { kind: 'orphan'; key: string; pos: number; result: string; id: string }
  | { kind: 'gap'; key: string; pos: number; bytes?: number; count?: number; excerpt?: string; partial?: boolean }

type Address = Pick<SearchHit, 'pos' | 'eventIndex' | 'blockIndex' | 'field' | 'toolUseId'>
interface Destination extends Address { key: string }

export function visitModel(pages: VisitPage[]) {
  const events = pages.flatMap(p => p.events)
  const positions = eventPositions(events)
  const items: ChatItem[] = []
  const notes: Exclude<VisitRow, { kind: 'message' }>[] = []
  const anchors: Destination[] = []
  const calls = new Map<string, string>()
  // A ordem é a do parser, antes de esconder blocos ou colapsar ações.
  // Reduzir cada bloco no mesmo acumulador também casa ferramentas entre páginas.
  for (const [i, evt] of events.entries()) {
    if (evt.kind !== 'assistant' && evt.kind !== 'user') {
      applyEventInto(items, evt)
      continue
    }
    const { content } = evt.message
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content ?? []
    for (const [blockIndex, block] of blocks.entries()) {
      const address = { ...positions[i], blockIndex }
      const start = items.length
      const before = items[start - 1]
      let orphan: string | undefined
      applyEventInto(items, { ...evt, message: { ...evt.message, content: [block] } }, (id, result) => {
        orphan = 'orphan-' + evt.pos + '-' + address.eventIndex + '-' + blockIndex
        notes.push({ kind: 'orphan', key: orphan, pos: evt.pos, id, result })
      })
      if (block.type === 'tool_result') {
        const toolUseId = block.tool_use_id
        const key = orphan ?? (toolUseId && calls.get(toolUseId))
        if (key) anchors.push({ ...address, field: 'tool_output', key, toolUseId })
        continue
      }
      const from = before?.kind === 'compact_boundary' && before !== items[start - 1] ? start - 1 : start
      for (let j = from; j < items.length; j++) {
        const item = items[j]
        if (!item.key) continue
        if (item.kind === 'tool_call') calls.set(item.id, item.key)
        anchors.push({ ...address, key: item.key, ...(item.kind === 'tool_call'
          ? { field: 'tool_input' as const, toolUseId: item.id }
          : { field: item.kind === 'thinking' ? 'thinking' as const : 'text' as const }) })
        break
      }
    }
  }
  for (const page of pages) {
    for (const line of page.omittedLines ?? []) {
      const last = notes.at(-1)
      if (last?.kind === 'gap' && last.partial && line.partial && last.bytes && last.pos + last.bytes === line.pos) {
        last.bytes += line.bytes
      } else notes.push({ ...line, key: 'gap-' + line.pos, kind: 'gap' })
    }
    if (page.omitted) notes.push({ ...page.omitted, kind: 'gap', key: 'gap-' + page.omitted.pos, excerpt: page.excerpt })
  }
  notes.sort((a, b) => a.pos - b.pos)
  const rows: VisitRow[] = []
  let begin = 0
  // Não deixar um grupo colapsado esconder um separador no meio.
  const flush = (end: number) => {
    for (const node of groupActions(items.slice(begin, end), false)) {
      if (node.kind === 'item' && node.item.kind === 'compact_boundary') continue
      const first = node.kind === 'item' ? node.item : node.items[0].item
      rows.push({ kind: 'message', key: nodeKey(node), pos: keyPos(first.key)!, node })
    }
    begin = end
  }
  for (const note of notes) {
    let end = begin
    while (end < items.length && keyPos(items[end].key)! < note.pos) end++
    flush(end)
    rows.push(note)
  }
  flush(items.length)
  // Uma lacuna impede deduzir o dia a partir da mensagem anterior. Janelas
  // contíguas e resultados órfãos, por sua vez, não interrompem a sequência.
  const stretch: Extract<VisitRow, { kind: 'message' }>[] = []
  const labelDays = () => {
    if (!stretch.length) return
    for (const [i, at] of dayLines(stretch.map(row => row.node), true)) stretch[i].day = at
    stretch.length = 0
  }
  for (const row of rows) {
    if (row.kind === 'message') stretch.push(row)
    else if (row.kind === 'gap') labelDays()
  }
  labelDays()
  return { items, rows, anchors }
}

export type VisitModel = ReturnType<typeof visitModel>
export function visitKey(model: VisitModel, target: Address) {
  const matches = model.anchors.filter(a => a.pos === target.pos && a.field === target.field
    && (target.toolUseId === undefined || target.toolUseId === a.toolUseId)
    && (target.eventIndex === undefined || target.eventIndex === a.eventIndex)
    && (target.blockIndex === undefined || target.blockIndex === a.blockIndex))
  if (matches.length > 1) return 'ambiguous'
  if (matches.length) return matches[0].key
  return model.rows.find(r => r.kind === 'gap' && (r.pos === target.pos ||
    (r.bytes && r.pos < target.pos && target.pos < r.pos + r.bytes)))?.key
}
export function rowContains(row: VisitRow, key: string) {
  return row.key === key || (row.kind === 'message' && row.node.kind === 'group' && row.node.items.some(x => x.item.key === key))
}
