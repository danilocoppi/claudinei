import { it, expect } from 'vitest'
import { serializeBroadcast } from '../src/routes/ws.js'

it.each(['assistant', 'user'])('envia uma única cópia do conteúdo de %s', kind => {
  const content = 'a'.repeat(65536)
  const flags = { agent_id: 'x', parent_tool_use_id: 'y', isMeta: true, isSynthetic: true, isCompactSummary: true, isApiErrorMessage: true }
  const raw = { ...flags, message: { content }, item: { aggregatedOutput: content } }
  const event = { kind, raw, message: { content } }
  const msg = { type: 'session_event', event, localId: 's' }
  const wire = serializeBroadcast(msg)
  expect(wire.length).toBeLessThan(content.length + 512)
  expect(JSON.parse(wire)).toEqual({ ...msg, event: { ...event, raw: flags } })
  expect(event.raw.item.aggregatedOutput).toBe(content)
  const system = { ...msg, event: { kind: 'system', subtype: 'message_error', raw: { message: 'erro' } } }
  expect(JSON.parse(serializeBroadcast(system))).toEqual(system)
})
