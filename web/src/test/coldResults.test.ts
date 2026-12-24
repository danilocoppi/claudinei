import { useStore } from '../store'
import { expect, it, vi } from 'vitest'
import { compactSlice } from '../chat/coldResults'
import { applyEvent } from '../chat/applyEvent'
import type { ChatItem } from '../types'

it('recupera a saída completa sob demanda, sem alterar a chamada original', () => {
  const result = '\uFEFF🧉Olá\n'.repeat(4000) + '\uD800'
  const items: ChatItem[] = [{ kind: 'tool_call', id: 'c', name: 'shell', input: {}, result, isError: true }]
  const cold = compactSlice(items).items
  expect(cold).not.toBe(items)
  expect(Object.getOwnPropertyDescriptor(cold[0], 'result')?.get).toBeDefined()
  expect(cold).toEqual(items)
  expect(compactSlice(cold).items).toBe(cold)
  const update = applyEvent(cold, { kind: 'user', raw: {}, message: { role: 'user', content: [
    { type: 'tool_result', tool_use_id: 'c', content: 'novo' },
  ] } })
  expect(update[0]).toMatchObject({ result: 'novo' })
  expect(cold[0]).toMatchObject({ result })
})

it('preserva o chat aberto e usa a versão mais nova ao comprimir e reabrir', async () => {
  const result = 'saída'.repeat(4000)
  const chat: Extract<ChatItem, { kind: 'tool_call' }>[] = [{ kind: 'tool_call', name: 'shell', id: 'a', input: {}, result }]
  useStore.setState({ chat: { a: chat }, activeLocalId: 'a' })
  useStore.getState().openSession('b')
  useStore.getState().openSession('a')
  await new Promise(resolve => setTimeout(resolve, 250))
  expect(useStore.getState().chat.a).toBe(chat)
  useStore.getState().openSession('b')
  const latest: ChatItem[] = [{ ...chat[0], result: result + '!' }]
  useStore.setState({ chat: { a: latest } })
  await vi.waitFor(() => expect(useStore.getState().chat.a).not.toBe(latest))
  useStore.getState().openSession('a')
  expect(useStore.getState().chat.a).toEqual(latest)
  useStore.getState().applyWsMessage({ type: 'sessions_snapshot', sessions: [] })
  expect(useStore.getState().chat.a).toBeUndefined()
})
