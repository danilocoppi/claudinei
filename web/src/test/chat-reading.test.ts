import { useStore } from '../store'
import { reducePage } from '../chat/reconcile'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { readingTurn } from '../chat/listHandle'
import { nodeKey } from '../chat/nodes'
import { useChatRows } from '../chat/useChatRows'
import type { ChatItem, SessionInfo } from '../types'

const work: SessionInfo = { localId: 's', projectId: 1, status: 'working', engine: 'claude', engineSessionId: 'c', updatedAt: '' }
const idle = { ...work, status: 'idle' as const }
const turn = (n: number): ChatItem[] => [
  { kind: 'user_text', text: 'pedido', key: 'u' + n },
  ...[1, 2, 3].map(i => ({ kind: 'assistant_text' as const, text: 'fala', key: 't' + n + i })),
]
const one = turn(1)
const two = [...one, ...turn(2)]
const folded = ['u1', 's:t11', 't13', 'u2', 's:t21', 't23']
afterEach(() => {
  cleanup()
  document.getSelection()?.removeAllRanges()
  document.body.replaceChildren()
})

function mount(follow = true, initial = one) {
  const el = document.createElement('div')
  el.textContent = 'fala'
  document.body.append(el)
  const { result, rerender } = renderHook(({ items, session, following }) =>
    useChatRows(items, session, following, { current: el }), { initialProps: { items: initial, session: work, following: follow } })
  return { el, keys: () => result.current.rows.map(nodeKey),
    update: (items: ChatItem[], session: SessionInfo, following = follow) => rerender({ items, session, following }) }
}

it('crescimento antes da descida da lista não é leitura acima e não mede posição', () => {
  const { el, keys, update } = mount()
  const height = vi.fn(() => 1200)
  Object.defineProperties(el, { scrollHeight: { get: height }, clientHeight: { value: 600 }, scrollTop: { value: 300 } })
  const more = [...one, { ...one[3], key: 't14' }]
  update(more, work)
  expect(readingTurn.current).toBeUndefined()
  update(more, idle)
  expect(keys()).toEqual(['u1', 's:t11', 't14'])
  expect(height).not.toHaveBeenCalled()
})

it('limpar a seleção no fim solta o turno mesmo sem rolar', () => {
  const { el, keys, update } = mount()
  document.getSelection()!.selectAllChildren(el)
  update(one, idle)
  expect(keys()).toHaveLength(4)
  act(() => {
    document.getSelection()!.removeAllRanges()
    document.dispatchEvent(new Event('selectionchange'))
  })
  expect(keys()).toEqual(folded.slice(0, 3))
  update(two, work)
  update(two, idle)
  expect(keys()).toEqual(folded)
})

it('sem aviso de seleção o próximo turno solta o anterior', () => {
  const { el, keys, update } = mount()
  document.getSelection()!.selectAllChildren(el)
  update(one, idle)
  document.getSelection()!.removeAllRanges()
  update(two, work)
  update(two, idle)
  expect(keys()).toEqual(folded)
})

it('acima do fim, espera o fechamento pelo próximo turno e solta ambos ao voltar', () => {
  const { update, keys } = mount(false)
  update(one.slice(0, 3), work)
  update(one, work)
  expect(readingTurn.current).toBeUndefined()
  update(two, work)
  expect(keys()).toHaveLength(8)
  update(two, idle)
  expect(keys()).toHaveLength(8)
  update(two, idle, true)
  expect(keys()).toEqual(folded)
})

it('uma página anterior não fecha a cauda, mesmo com outro pedido no topo', () => {
  const { update } = mount(false)
  update([...turn(0), ...one], work)
  expect(readingTurn.current).toBeUndefined()
})

it('confere a data de fim também se só o carimbo da sessão mudou', () => {
  const { update, keys } = mount()
  const dated = one.map((item, n) => ({ ...item, at: 5000 + n }))
  update(dated, { ...work, turnEndedAt: new Date(3000).toISOString() })
  expect(keys()).toHaveLength(4)
  update(dated, { ...work, turnEndedAt: new Date(5000).toISOString() })
  expect(keys()).toEqual(folded.slice(0, 3))
})

it('releitura sem as três ações do filho e página no topo preservam só os turnos em leitura', () => {
  const page = (pos: number) => ({
    before: pos, atStart: !pos, events: ['pedido', 'primeira', 'segunda', 'última'].map((text, i) => ({
      kind: i ? 'assistant' as const : 'user' as const, raw: {}, pos: pos + i,
      message: { role: i ? 'assistant' : 'user', content: [{ type: 'text' as const, text }] },
    })),
  })
  const old = reducePage(page(10).events).items
  const next = reducePage(page(20).events).items.map((it, i) => ({ ...it, key: 'l' + i }))
  next.splice(2, 0, ...[4,5,6].map(i => ({ kind: 'tool_call' as const, id: 'r' + i, name: 'Read',
    input: {}, key: 'l' + i, fromSubagent: true, parentId: 'a' })))
  const live = [...old, ...next]
  useStore.setState({ chat: { s: live }, historyCursor: {}, folds: {}, sessions: { s: idle } })
  const { update, keys } = mount(false, live)
  update(live, idle)
  const st = useStore.getState()
  act(() => st.setHistoryTail('s', { ...page(10), events: [...page(10).events, ...page(20).events] }, 'c'))
  const read = () => useStore.getState().chat.s
  update(read(), idle)
  const expected = ['p10', 's:p11', 'p13', 'p20', 'p21', 'p22', 'p23']
  expect(keys()).toEqual(expected)
  expect(readingTurn.current?.key).toBe('p23')
  act(() => st.prependHistory('s', page(0), 10))
  update(read(), idle)
  expect(keys()).toEqual(['p0', 's:p1', 'p3', ...expected])
  const more = [...read(), ...turn(3)]
  update(more, work)
  update(more, idle)
  expect(keys().slice(-8)).toEqual(['p20', 'p21', 'p22', 'p23', 'u3', 't31', 't32', 't33'])
})

it('se faltar a chave só o último turno encerrado espera, inclusive com um turno novo', () => {
  const { update, keys } = mount(false, two)
  update(two, idle)
  const other = [...one, ...turn(4)]
  update(other, idle)
  expect(keys()).toEqual(['u1', 's:t11', 't13', 'u4', 't41', 't42', 't43'])
  update([...other, ...turn(5)], work)
  expect(keys().filter(k => k.startsWith('s:'))).toEqual(['s:t11'])
})

it('quando a última ação não tem par, recua até o vizinho do turno original', () => {
  const live: ChatItem[] = [{ kind: 'user_text', key: 'l1', text: 'oi' },
    { kind: 'assistant_text', key: 'l2', text: 'etapa' },
    { kind: 'tool_call', key: 'l3', name: 'Read', input: {}, id: 't', fromSubagent: true }]
  const { update } = mount(false, live)
  update(live, idle)
  useStore.setState({ chat: { s: [...live, { kind: 'user_text', key: 'l4', text: 'novo' }] }, historyCursor: {} })
  act(() => useStore.getState().setHistoryTail('s', { before: 0, atStart: true, events: [
    { kind: 'user', raw: {}, pos: 1, message: { role: 'user', content: 'oi' } },
    { kind: 'assistant', raw: {}, pos: 2, message: { role: 'assistant', content: [{ type: 'text', text: 'etapa' }] } },
    { kind: 'user', raw: {}, pos: 3, message: { role: 'user', content: 'novo' } },
  ] }, 'c'))
  expect(readingTurn.current?.key).toBe('p2')
})
