import { describe, expect, it } from 'vitest'
import { applyEvent } from '../chat/applyEvent'
import { mergeOlder, mergeTail, reducePage } from '../chat/reconcile'
import { classifyChat } from '../chat/roles'
import type { ChatItem, ClaudeEvent, ContentBlock, SessionInfo } from '../types'

const session: SessionInfo = { localId: 's', engine: 'claude', engineSessionId: 'c', projectId: 1, status: 'idle', updatedAt: '' }
const working = { ...session, status: 'working' as const }
const user = (content: string, midTurn?: true): ClaudeEvent => ({ kind: 'user', message: { role: 'user', content }, midTurn, raw: {} })
const say = (text = 'ok'): ChatItem => ({ kind: 'assistant_text', text })
const start: ChatItem = { kind: 'user_text', text: 'continue' }
const tool = (id: string, name = 'Bash'): ChatItem => ({ kind: 'tool_call', name, id, input: {} })
const note = (taskId = 'a', status = 'running', extra: Partial<Extract<ChatItem, { kind: 'system_note' }>> = {}): ChatItem =>
  ({ kind: 'system_note', text: 'ok', taskId, status, midTurn: true, ...extra })
const roles = (items: ChatItem[], s = session) => classifyChat(items, s).map(row => row.role)
const liveNote = (id: string, extra = {}): ClaudeEvent => ({
  kind: 'system', subtype: 'task_notification',
  raw: { summary: 'a & b', task_id: id, tool_use_id: 't' + id, status: 'completed', ...extra },
})
const storedNote = (id: string, extra = '') => user('<task-notification><task-id>' + id + '</task-id><tool-use-id>t' + id +
  '</tool-use-id><status>completed</status><summary>a &amp; b</summary>' + extra + '</task-notification>')
const history = (events: ClaudeEvent[]) => ({ events: events.map((e, pos) => ({ ...e, pos })), before: 0, atStart: true })

it('cinco filhos, comandos semelhantes, erro, licença, arquivo, pergunta e orientação dão os mesmos papéis após releitura', () => {
  const children = ['1', '2', '3', '4', '5']
  const assistant = (content: ContentBlock[]): ClaudeEvent => ({ kind: 'assistant', raw: {}, message: { role: 'assistant', content } })
  const call = (id: string, name = 'Bash') => assistant([{ type: 'tool_use', name, id, input: { command: 'test' } }])
  const result = (id: string, is_error = false): ClaudeEvent => ({ kind: 'user', raw: {}, message: { role: 'user',
    content: [{ type: 'tool_result', tool_use_id: id, content: '', is_error }] } })
  const seq = (live: boolean) => [
    user('ok'), ...children.flatMap(id => [call('t' + id, 'Agent'), result('t' + id)]),
    call('a'), result('a'), call('b'), result('b', true), call('permission', 'ExitPlanMode'),
    ...children.map(id => live ? liveNote(id, { result: 'texto privado', output_file: '/tmp/arquivo' })
      : storedNote(id, '<result>texto privado</result><output-file>/tmp/arquivo</output-file>')),
    call('q', 'AskUserQuestion'), user('ok', true), assistant([{ type: 'text', text: 'ok' }]),
    assistant([{ type: 'thinking', thinking: 'ok' }, { type: 'text', text: 'ok' }]),
  ]
  const live = seq(true).reduce(applyEvent, [] as ChatItem[])
  const page = history(seq(false))
  const stored = reducePage(page.events).items
  expect(live.map(({ key, ...it }) => it)).toEqual(stored.map(({ key, ...it }) => it))
  expect(live[9]).toMatchObject({ taskId: '1', toolUseId: 't1', status: 'completed', hasResult: true })
  expect(JSON.stringify(stored)).not.toMatch(/privado|arquivo/)
  expect(roles(live)).toEqual(['operator', ...Array(6).fill('step'), 'failure', 'intervention',
    ...Array(5).fill('background'), 'intervention', 'intervention', 'visible', 'step', 'final'])
  expect(roles(live)).toEqual(roles(stored))
  expect(mergeTail(live, page, {}).items).toEqual(stored)
})

it('reconecta sem duplicar retornos, mesmo resumo entre tarefas e ordens diferentes', () => {
  const live = [liveNote('b'), liveNote('a')].reduce(applyEvent, [] as ChatItem[])
  const page = history([storedNote('a'), storedNote('b')])
  const first = mergeTail(live, page, {})
  expect(first.renamed).toEqual({ [live[0].key!]: 'p1', [live[1].key!]: 'p0' })
  const replay = mergeTail(applyEvent(first.items, liveNote('a')), page, {})
  expect(replay.items).toEqual(first.items)
  expect(mergeTail([live[0]], history([user('<task-notification><summary>a &amp; b</summary></task-notification>')]), {}).items).toHaveLength(1)
})

describe('papéis por turno', () => {
  it('último texto principal só no fechamento, sem olhar palavras ou tamanho', () => {
    const items = [start, say('erro'), say('x'.repeat(5000)), { ...say(), parentId: 'child', fromSubagent: true }, tool('x')]
    expect(roles(items, working)).toEqual(['operator', 'step', 'step', 'visible', 'step'])
    expect(roles(items)).toEqual(['operator', 'step', 'final', 'visible', 'step'])
    expect(roles([start, tool('x'), start, say()], working)).toEqual(['operator', 'step', 'operator', 'step'])
    expect(roles([start, say(), note('b', 'completed', { midTurn: undefined }), say()], working))
      .toEqual(['operator', 'final', 'background', 'step'])
    expect(roles([start, say(), note(), say(), { ...start, midTurn: true }, say()]))
      .toEqual(['operator', 'step', 'background', 'step', 'intervention', 'final'])
  })

  it('interrupção ou recusa, falha do motor e bloqueio não são passos', () => {
    for (const marker of ['[Request interrupted by user]', '[Request interrupted by user for tool use]', '<turn_aborted>x</turn_aborted>']) {
      expect(roles(applyEvent([start, say()], user(marker)))).toEqual(['operator', 'final', 'intervention'])
    }
    expect(roles([start, { kind: 'assistant_text', text: 'ok', isApiError: true }, { kind: 'command_output', text: 'x', isError: true }]))
      .toEqual(['operator', 'failure', 'failure'])
    expect(roles([start, ...['failed', 'killed', 'stopped', 'blocked', 'denied'].map(s => note('a', s))]))
      .toEqual(['operator', 'failure', 'failure', 'failure', 'intervention', 'intervention'])
    expect(roles([tool('lic'), tool('q')], { ...working, pendingQuestion: { toolUseId: 'q', questions: [] },
      pendingPermissions: [{ requestId: 'r', toolUseId: 'lic', toolName: 'Bash', input: {}, rules: [], createdAt: 1, expiresAt: 2 }] }))
      .toEqual(['intervention', 'intervention'])
    expect(roles([note(''), { ...start, fromEngine: true }, tool('x', 'show_page')])).toEqual(['visible', 'visible', 'visible'])
  })
})

it('entrega repetida não descarta ferramentas novas nem esconde outra tarefa com o mesmo resumo', () => {
  const page = history([storedNote('a')])
  const confirmed = reducePage(page.events).items
  const fresh = { ...tool('fresh'), key: 'l901' }
  const again = mergeTail(applyEvent([...confirmed, fresh], liveNote('a')), page, {})
  expect(again.items).toEqual([...confirmed, fresh])
  const other = mergeTail(applyEvent(confirmed, liveNote('b')), page, {})
  expect(other.items).toHaveLength(2)
  const both = mergeTail(applyEvent([], liveNote('a')), history([storedNote('a'), storedNote('a')]), {})
  expect(both.items).toHaveLength(2)
})

it('o evento sem status conserva sua fase e um resultado não injeta estado nem identidade', () => {
  const xml = '<task-notification><task-id>a</task-id><event>progress</event>' +
    '<result><task-id>b</task-id><status>completed</status></result></task-notification>'
  const [it] = applyEvent([], user(xml))
  expect(it).toMatchObject({ kind: 'system_note', taskId: 'a', event: 'progress', hasResult: true })
  expect(it).not.toHaveProperty('status')
  expect(roles([note('a', 'unknown')])).toEqual(['visible'])
})

it('atualizar o progresso é passo mesmo ao repetir bloqueios, salvo falha', () => {
  const progress = (input: unknown): Extract<ChatItem, { kind: 'tool_call' }> => ({ kind: 'tool_call', id: 'p', name: 'mcp__hermes__update_progress', input })
  expect(roles([progress({ waiting: ['pergunta'] }), progress({ tasks: [{ status: 'blocked' }] }),
    progress({ tasks: [{ status: 'done' }] }), progress({ title: 'blocked' }),
    { ...progress({ waiting: ['pergunta'] }), isError: true }]))
    .toEqual(['step', 'step', 'step', 'step', 'failure'])
})

it('a orientação e o aviso ao vivo durante o trabalho não fecham o turno antes da confirmação', async () => {
  const { useStore } = await import('../store')
  const before = useStore.getState()
  try {
    useStore.setState({ sessions: { s: working }, chat: { s: [start, say()] } })
    before.addLocalUserText('s', 'ok')
    before.applyWsMessage({ type: 'session_event', localId: 's', event: liveNote('b') })
    const live = [...useStore.getState().chat.s, say()]
    const stored = [start, say(), { ...start, midTurn: true as const }, note('b', 'completed'), say()]
    expect(roles(live, working)).toEqual(roles(stored, working))
    expect(roles(live)).toEqual(roles(stored))
  } finally {
    useStore.setState(before, true)
  }
})

it('um único retorno por dois caminhos antes da releitura conta uma vez, falha distinta continua presente', () => {
  const live = [liveNote('a'), storedNote('a')].reduce(applyEvent, [] as ChatItem[])
  const page = history([storedNote('a')])
  const merged = mergeTail(live, page, {})
  expect(merged.items).toHaveLength(1)
  expect(Object.values(merged.renamed)).toEqual(['p0', 'p0'])
  const failed = [liveNote('a', { status: 'failed' }), liveNote('a')].reduce(applyEvent, [] as ChatItem[])
  expect(mergeTail(failed, page, {}).items.map(i => i.kind === 'system_note' && i.status)).toContain('failed')
})

it('não apaga resultado ou anexo da mesma tarefa e conserva estado parcial de servidor anterior', () => {
  const live = applyEvent([], liveNote('a', { status: undefined }))
  expect(mergeTail(live, history([storedNote('a')]), {}).items).toHaveLength(1)
  const body = '<task-notification><task-id>a</task-id><status>completed</status><summary>a &amp; b</summary></task-notification>'
  const partial = mergeTail(applyEvent([], liveNote('a')), history([user(body)]), {})
  expect(partial.items).toHaveLength(1)
})

it('ler imagem é passo mesmo entre páginas, exibir uma página continua visível', () => {
  const call: ClaudeEvent = { kind: 'assistant', message: { role: 'assistant',
    content: [{ type: 'tool_use', id: 'call', name: 'Read', input: {} }] }, raw: {}, pos: 1 }
  const result: ClaudeEvent = { kind: 'user', message: { role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'call', content: [{ type: 'image' }] }] }, raw: {}, pos: 2 }
  const { orphanResults } = reducePage([result])
  const items = reducePage([call, result]).items
  expect(items[0]).toHaveProperty('result')
  expect(roles(items)).toEqual(['step'])
  expect(roles(['browser_screenshot', 'show_page'].map(name => ({ kind: 'tool_call', id: name, name, input: {} }))))
    .toEqual(['step', 'visible'])
  expect(roles(mergeOlder([], { events: [call], before: 0, atStart: true }, orphanResults).items)).toEqual(['step'])
})

it('uma confirmação antiga não absorve o retorno de outra chamada ou turno', () => {
  const page = history([storedNote('a')])
  const confirmed = reducePage(page.events).items
  const other = applyEvent(confirmed, liveNote('a', { tool_use_id: 'another' }))
  expect(mergeTail(other, page, {}).items).toHaveLength(2)
  const next = applyEvent([...confirmed, { ...start, key: 'l99' }], liveNote('a'))
  expect(mergeTail(next, page, {}).items).toHaveLength(3)
})

it('reenvio de retorno não desloca a âncora do item que chegou depois', () => {
  const page = history([storedNote('a'), { kind: 'assistant', raw: {}, message: {
    role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }])
  const confirmed = reducePage(page.events).items
  const next = applyEvent(confirmed, liveNote('a'))
  const fresh = { ...tool('fresh'), key: 'l902' }
  const merged = mergeTail([...next, fresh], page, {})
  expect(merged.items.at(-1)).toBe(fresh)
})

it('aviso com evento desconhecido e sem estado não some, nem parte o turno se veio na fila', () => {
  const unknown = note('a', 'running', { status: undefined, event: 'future' })
  expect(roles([start, say(), unknown, say()], working)).toEqual(['operator', 'step', 'visible', 'step'])
})

it('uma tag de resultado truncada protege o conteúdo e não cria identidade a partir dele', () => {
  const xml = '<task-notification><summary>ok</summary><result><task-id>falso</task-id><status>completed</status></task-notification>'
  const [it] = applyEvent([], user(xml))
  expect(it).toMatchObject({ text: 'ok', hasResult: true })
  expect(it).not.toHaveProperty('taskId')
  expect(roles([it])).toEqual(['visible'])
})

it('a presença de resultado distingue um retorno reenviado de um aviso sem estado final', () => {
  for (const hasResult of [true, false]) {
    const event = liveNote('a', { status: undefined, ...(hasResult && { result: 'ok' }) })
    const page = history([event])
    const confirmed = reducePage(page.events).items
    const replay = applyEvent(confirmed, event)
    expect(mergeTail(replay, page, {}).items).toHaveLength(hasResult ? 1 : 2)
  }
})
