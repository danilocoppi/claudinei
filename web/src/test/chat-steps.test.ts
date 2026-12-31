import { expect, it } from 'vitest'
import type { ChatItem, SessionInfo } from '../types'
import { groupActions } from '../chat/grouping'
import { buildChatRows } from '../chat/rows'
import { nodeIndexOfItem, nodeKey, prependedNodes } from '../chat/nodes'
import { classifyChat } from '../chat/roles'
import { foldsToOpen } from '../chat/find'
import { useStore } from '../store'

const idle: SessionInfo = { localId: 's', projectId: 1, status: 'idle', engine: 'claude', engineSessionId: 'c', updatedAt: '' }
const working = { ...idle, status: 'working' as const }
const user = { kind: 'user_text', text: 'oi', key: 'p0' } as const
const text = (key: string): ChatItem => ({ kind: 'assistant_text', text: key, key })
const tool = (key: string, name = 'Read', isError = false): ChatItem => ({ kind: 'tool_call', key, id: key, name, input: {}, isError })
const items = [user, text('p1'), tool('p2'), tool('p3', 'Read', true), tool('p4'), text('p5'), text('p6')]
const rows = (list = items, s = idle, folds?: Record<string, true>) => buildChatRows(list, s, folds, true)

it('só recolhe passos de turnos fechados, preservando a falha e a resposta', () => {
  expect(rows().map(nodeKey)).toEqual(['p0', 's:p1', 'p3', 's:p4', 'p6'])
  expect(rows([...items, { ...user, key: 'p7' }, text('p8'), tool('p9')], working).map(nodeKey))
    .toEqual(['p0', 's:p1', 'p3', 's:p4', 'p6', 'p7', 'p8', 'p9'])
  expect(rows(items, working)).toEqual(groupActions(items, true))
  for (const s of [
    { ...idle, pendingQuestion: { toolUseId: 'q', questions: [] } },
    { ...idle, pendingPermissions: [{ requestId: 'r', toolUseId: 'p2', toolName: 'Read', input: {}, rules: [], createdAt: 1, expiresAt: 2 }] },
  ]) expect(rows(items, s)).toEqual(groupActions(items, false))
  expect(rows(items, { ...working, backgroundOnly: true })).toEqual(rows())
})

it('ferramenta ou grupo isolado não economiza linha, duas ações interrompidas sim', () => {
  for (const n of [1, 3, 5]) {
    const list = [user, ...Array.from({ length: n }, (_, i) => tool('a' + i))]
    expect(rows(list)).toEqual(groupActions(list, false))
  }
  expect(rows([user, tool('a'), tool('b'), { ...user, key: 'c', interruption: 'interrupted' }]).map(nodeKey))
    .toEqual(['p0', 's:a', 'c'])
  expect(rows([user, tool('a'), tool('b'), tool('c', 'ExitPlanMode'), tool('d'), tool('e')]).map(nodeKey))
    .toEqual(['p0', 's:a', 'c', 's:d'])
})

it('duração termina no próximo item do turno ou no último passo se não houver próximo', () => {
  const steps = [{ ...tool('a'), at: 1000 }, { ...tool('b'), at: 2500 }]
  expect(rows([...steps, { ...text('c'), at: 6000 }])[0]).toMatchObject({ duration: 5000 })
  expect(rows([...steps, { ...user, at: 6000 }])[0]).toMatchObject({ duration: 1500 })
  for (const at of [undefined, 0, NaN, Infinity, 1999]) {
    expect(rows([...steps, { ...text('c'), at }])[0]).not.toHaveProperty('duration')
  }
})

it('herda qualquer membro aberto, confirma a chave e preserva o índice ao juntar página', () => {
  const list = [tool('l1'), tool('l2'), tool('l3'), text('l4'), text('l5')]
  for (const id of ['l2:group', 'l3:tool', 'l1:thinking', 'l4:steps']) {
    expect(rows(list, idle, { [id]: true }).map(nodeKey)).toEqual(['s:l1', 'l1', 'l2', 'l3', 'l4', 'l5'])
  }
  const st = useStore.getState()
  st.setFold('s', 'l2:steps', true)
  st.renameFolds('s', { l2: 'p2' })
  list[1] = tool('p2')
  const before = rows(list, idle, useStore.getState().folds.s)
  const after = rows([text('p0'), ...list], idle, useStore.getState().folds.s)
  expect(nodeIndexOfItem(after, 'p2')).toBe(3)
  expect(prependedNodes(before, after)).toBe(1)
  expect(foldsToOpen(rows(), items, 'p2', 'tool_output')).toEqual(['p1:steps', 'p2:tool'])
})

it('semente fixa, cada item em uma linha e só passos do mesmo turno em cada dobra', () => {
  let seed = 81623
  const rand = () => (seed = Math.imul(1664525, seed) + 1013904223 >>> 0)
  let count = 0
  for (let n = 0; n < 150; n++) {
    const folds: Record<string, true> = {}
    const list = Array.from({ length: 125 }, (_, i) => {
      const key = 'p' + i
      if (rand() % 9 === 0) folds[key + ':steps'] = true
      return { ...[user, text(key), tool(key), tool(key, 'Read', true), tool(key, 'AskUserQuestion'),
        tool(key, 'ExitPlanMode'), text(key), tool(key), tool(key)][rand() % 9], key }
    })
    const s = n % 2 ? idle : working
    const classified = classifyChat(list, s)
    expect(buildChatRows(list, s, folds, false)).toEqual(groupActions(list, s.status === 'working'))
    const seen: number[] = []
    for (const row of rows(list, s, folds)) {
      if (row.kind === 'item') { seen.push(row.index); continue }
      if (row.kind === 'steps') {
        count++
        expect(row.items.every(x => classified[x.index].role === 'step' &&
          classified[x.index].turn === classified[row.start].turn)).toBe(true)
        if (row.open) continue
      }
      seen.push(...row.items.map(x => x.index))
    }
    expect(seen).toEqual(list.map((_, i) => i))
  }
  expect(count).toBeGreaterThan(500)
})

const stamp = '2026-12-30 12:00:00'
const end = Date.parse('2026-12-30T12:00:00Z')
const dated = items.map((item, i) => ({ ...item, at: end - 5000 + 1000 * i }))
const resumed = { ...working, turnEndedAt: stamp }

it.each(['starting', 'working', '/compact', '!pwd'])('mantém a resposta e os passos encerrados em %s', state => {
  const s: SessionInfo = state === 'starting' ? { ...working, status: 'starting' } : resumed
  const commands: ChatItem[] = state === 'starting' || state === 'working' ? [] : [
    { kind: 'local_command', command: state, key: 'l1', at: end + 5000 },
    { kind: 'command_output', text: '...', key: 'l2', at: end + 9000 },
  ]
  const list = [...dated, ...commands]
  expect(rows(list, s)).toEqual(rows(list))
  expect(classifyChat(list, s)[6].role).toBe('final')
})

it('o carimbo tem um segundo de tolerância e não encerra o próximo trabalho', () => {
  const next = items.map((it, i) => ({ ...it, key: 'n' + i, at: end + 1001 + i }))
  expect(rows([...dated, ...next], resumed).map(nodeKey)).toEqual([...rows(dated).map(nodeKey), ...next.map(it => it.key)])
  expect(rows([...dated, { ...tool('n'), at: end + 1001 }], resumed).some(n => n.kind === 'steps')).toBe(false)
  expect(rows(dated, { ...resumed, turnEndedAt: 'inválido' })).toEqual(groupActions(dated, true))
  expect(rows(dated, { ...resumed, pendingQuestion: { toolUseId: 'q', questions: [] } })).toEqual(groupActions(dated, true))
  expect(rows(dated, { ...resumed, pendingPermissions: [{ requestId: 'r', toolUseId: 'p2', toolName: 'Bash', input: {}, rules: [], createdAt: 1, expiresAt: 2 }] })).toEqual(groupActions(dated, true))
  const three = [tool('a'), tool('b'), tool('c')].map(it => ({ ...it, at: end }))
  expect(rows(three, resumed)).toEqual(rows(three))
})
