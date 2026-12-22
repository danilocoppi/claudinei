import { describe, it, expect, vi } from 'vitest'
import { attachTurns, occurrenceOf } from '../undo/attachTurns'
import { editTargetOf } from '../components/undo/EditFromHereDialog'
import { CONVERSATION_REWOUND_NOTE, turnKey, withNote, type TurnDto } from '../../../shared/undo'
import { applyEvent } from '../chat/applyEvent'

// A turnKey espiada (mesmo comportamento) para contar quantas vezes o attachTurns a chama.
vi.mock('../../../shared/undo', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/undo')>()
  return { ...actual, turnKey: vi.fn(actual.turnKey) }
})
import type { ChatItem, ClaudeEvent } from '../types'

let nextId = 1
const turn = (key: string | null, over: Partial<TurnDto> = {}): TurnDto => ({
  id: nextId++, localId: 'L', projectId: 1, engine: 'claude', origin: key === null ? 'engine' : 'operator',
  key: key === null ? null : turnKey(key), midTurn: false, state: 'ok', limited: false, endKind: 'result',
  summary: null, lastRun: null, startedAt: '2026-11-21T00:00:00Z', endedAt: '2026-11-21T00:01:00Z', ...over,
})
const user = (text: string): ChatItem => ({ kind: 'user_text', text })
const reply = (text: string): ChatItem => ({ kind: 'assistant_text', text })
const tool = (id: string): ChatItem => ({ kind: 'tool_call', id, name: 'Bash', input: { command: 'ls' } })

/** As posições como [id do turno, itemIndex, afterIndex], na ordem devolvida. */
const placed = (items: ChatItem[], turns: TurnDto[]) =>
  attachTurns(items, turns).map(p => [p.turn.id, p.itemIndex, p.afterIndex])

describe('attachTurns', () => {
  it('casa do mais novo ao mais velho com textos repetidos', () => {
    const items = [user('continue'), reply('a'), user('continue'), reply('b'), user('continue'), reply('c')]
    // Só dois turnos gravados com "continue": os dois mais recentes.
    const t1 = turn('continue')
    const t2 = turn('  continue \n')
    expect(placed(items, [t1, t2])).toEqual([[t1.id, 2, 3], [t2.id, 4, 5]])
  })

  it('linha depois do último item do bloco', () => {
    const items = [user('faça X'), reply('ok'), tool('t1'), reply('feito'), user('faça Y'), tool('t2')]
    const a = turn('faça X')
    const b = turn('faça Y')
    expect(placed(items, [a, b])).toEqual([[a.id, 0, 3], [b.id, 4, 5]])
  })

  it('a nota grudada na mensagem seguinte fecha o bloco anterior', () => {
    const items: ChatItem[] = [
      user('faça X'), reply('ok'),
      { kind: 'claudinei_message', reason: 'files_reverted', text: 'nota' }, user('faça Y'),
    ]
    const a = turn('faça X')
    const b = turn('faça Y')
    expect(placed(items, [a, b])).toEqual([[a.id, 0, 1], [b.id, 3, 3]])
  })

  it('turno engine vai depois do anterior', () => {
    const items = [user('faça X'), reply('ok'), reply('acordei sozinho'), user('faça Y'), reply('y')]
    const a = turn('faça X')
    const e = turn(null)
    const b = turn('faça Y')
    expect(placed(items, [a, e, b])).toEqual([[a.id, 0, 2], [e.id, null, 2], [b.id, 3, 4]])
  })

  it('turno não casado sem anterior casado vai para o começo', () => {
    const items = [user('faça Y'), reply('y')]
    const velho = turn('fora da página')
    const b = turn('faça Y')
    expect(placed(items, [velho, b])).toEqual([[velho.id, null, -1], [b.id, 0, 1]])
  })

  it('task_message e scheduled_message casam pela chave do corpo', () => {
    const items: ChatItem[] = [
      { kind: 'task_message', from: 'Outro', text: 'rode os testes' }, reply('ok'),
      { kind: 'scheduled_message', name: 'Diário', run: 3, text: 'resuma o dia' }, reply('feito'),
      { kind: 'claudinei_message', reason: 'goal_start', text: 'New goal: x. Work toward it turn after turn. Only when it is entirely met, call goal_done with the evidence.', criterion: 'x' },
    ]
    const a = turn('[Task from Outro]: rode os testes', { origin: 'task' })
    const b = turn('[Agendamento: Diário #3]: resuma o dia', { origin: 'schedule' })
    const c = turn('[Claudinei: goal start]: New goal: x. Work toward it turn after turn. Only when it is entirely met, call goal_done with the evidence.', { origin: 'goal' })
    expect(placed(items, [a, b, c])).toEqual([[a.id, 0, 1], [b.id, 2, 3], [c.id, 4, 4]])
  })

  it('o aviso da cópia (selo sem dois-pontos) casa com a chave que o servidor calcula do texto inteiro', () => {
    // `copyNoticeText` de server/src/delegate/texts.ts, duas perguntas numa mensagem.
    const texto = '[Claudinei: question answered by a copy] Vaexa asked: "qual a porta?". A copy of your conversation answered: "A porta é **8080**.". If this is wrong or out of date given what you are doing now, send the correction to Vaexa with dispatch_task.'
      + '\n\n[Claudinei: question answered by a copy] NFE asked: "[WIP] e o build?". A copy of your conversation answered: "quebrou". If this is wrong or out of date given what you are doing now, send the correction to NFE with dispatch_task.'
    const [item] = applyEvent([], { kind: 'user', message: { role: 'user', content: texto }, raw: { type: 'user' } } as never)
    expect(item).toMatchObject({ kind: 'claudinei_message', reason: 'copy_answer' })
    const items: ChatItem[] = [item, reply('ok, vou corrigir')]
    const t = turn(texto, { origin: 'claudinei' })
    expect(placed(items, [t])).toEqual([[t.id, 0, 1]])
    expect(occurrenceOf(items, 0).key).toBe(t.key)
  })

  it('corpo de tarefa e agendamento que começa com colchete: a chave é a do servidor com o envelope', () => {
    const items: ChatItem[] = [
      { kind: 'task_message', from: 'X', text: '[WIP] foo' }, reply('ok'),
      { kind: 'scheduled_message', name: 'Diário', run: 2, text: '[docs](http://x) leia' }, reply('lido'),
      { kind: 'claudinei_message', reason: 'task_result', text: '[nota] resultado', tasks: [] },
    ]
    const a = turn('[Task from X]: [WIP] foo', { origin: 'task' })
    const b = turn('[Agendamento: Diário #2]: [docs](http://x) leia', { origin: 'schedule' })
    const c = turn('[Claudinei: task result]: [nota] resultado', { origin: 'claudinei' })
    expect(a.key).toBe('[WIP] foo')
    expect(b.key).toBe('[docs](http://x) leia')
    expect(placed(items, [a, b, c])).toEqual([[a.id, 0, 1], [b.id, 2, 3], [c.id, 4, 4]])
    expect(occurrenceOf(items, 0).key).toBe('[WIP] foo')
    expect(occurrenceOf(items, 2).key).toBe('[docs](http://x) leia')
  })

  it('o texto digitado com colchete segue a chave do servidor (sem envelope a pôr)', () => {
    const items = [user('[WIP] foo'), reply('ok')]
    const a = turn('[WIP] foo')
    expect(a.key).toBe('foo')
    expect(placed(items, [a])).toEqual([[a.id, 0, 1]])
    expect(occurrenceOf(items, 0)).toEqual({ key: 'foo', occurrence: 0 })
  })

  it('não refaz as chaves dos itens que já viu', () => {
    const items = [user('continue'), reply('a'), user('faça Y'), tool('t'), user('continue')]
    const turns = [turn('continue'), turn('faça Y'), turn('continue')]
    const spy = vi.mocked(turnKey)
    spy.mockClear()
    const first = placed(items, turns)
    const calls = spy.mock.calls.length
    expect(calls).toBe(3)
    // Mesma lista, ou a lista com um item novo no fim: só o novo é calculado.
    expect(placed(items, turns)).toEqual(first)
    expect(spy.mock.calls.length).toBe(calls)
    placed([...items, user('mais uma')], turns)
    expect(spy.mock.calls.length).toBe(calls + 1)
    occurrenceOf(items, 0)
    expect(spy.mock.calls.length).toBe(calls + 1)
  })

  it('muitos textos repetidos: casa igual à busca do mais novo ao mais velho', () => {
    const items: ChatItem[] = []
    for (let i = 0; i < 40; i++) items.push(user(i % 3 === 0 ? 'continue' : `msg ${i % 5}`), reply(String(i)))
    const turns = items.filter((_, i) => i % 2 === 0 && i % 7 !== 0).map(it => turn((it as { text: string }).text))
    // Referência: a busca linear de antes, do mais novo ao mais velho.
    const expected: Array<number | null> = []
    let limit = items.length
    for (let k = turns.length - 1; k >= 0; k--) {
      let hit: number | null = null
      for (let i = limit - 1; i >= 0; i--) {
        if (items[i].kind === 'user_text' && turnKey((items[i] as { text: string }).text) === turns[k].key) { hit = i; limit = i; break }
      }
      expected[k] = hit
    }
    expect(attachTurns(items, turns).map(p => p.itemIndex)).toEqual(expected)
  })

  it('item sem turno não ganha linha', () => {
    const items = [user('digitado antes do Claudinei gravar turnos'), reply('a'), user('faça Y'), reply('b')]
    const b = turn('faça Y')
    expect(placed(items, [b])).toEqual([[b.id, 2, 3]])
  })

  it('mensagem de subagente ou da engine não é do operador, e interactive não vai no chat', () => {
    const items: ChatItem[] = [
      user('faça X'),
      { kind: 'user_text', text: 'faça X', fromSubagent: true, parentId: 'p' },
      { kind: 'user_text', text: 'skill', fromEngine: true },
      reply('ok'),
    ]
    const a = turn('faça X')
    const i = turn('faça X', { origin: 'interactive' })
    expect(placed(items, [a, i])).toEqual([[a.id, 0, 3]])
  })

  describe('pacote da ⇄ (troca de motor)', () => {
    // Saída do `buildHandoff` com o pedido do `withRequest` (server/src/branch/handoff.ts).
    const PACOTE = '[Claudinei: context handoff]: This conversation continues one held with Claude Code in this same folder. Below are its 2 most recent messages, whole, oldest first (about 13 tokens). The full conversation is at /home/u/.claude/projects/-tmp-x/abc.jsonl; read it only if you need something older. If no request follows, reply with one short line confirming you have the context.\n\n=== operator ===\noi\n\n=== agent ===\nolá, tudo certo\n\n=== request ===\nfaça a'
    const formatos = [
      ['histórico (content em string)', (text: string) => ({ kind: 'user', message: { role: 'user', content: text }, raw: { type: 'user' } })],
      ['eco ao vivo (content em lista)', (text: string) => ({ kind: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, raw: {} })],
    ] as const
    const montar = (primeira: string, evt: (text: string) => object): ChatItem[] => {
      let items: ChatItem[] = []
      items = applyEvent(items, evt(primeira) as ClaudeEvent)
      items = applyEvent(items, { kind: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'feito a' }] }, raw: {} } as ClaudeEvent)
      items = applyEvent(items, evt('agora b') as ClaudeEvent)
      items = applyEvent(items, { kind: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'feito b' }] }, raw: {} } as ClaudeEvent)
      return items
    }

    it.each(formatos)('a linha do turno 1 fica depois do cartão do pacote (%s)', (_nome, evt) => {
      const items = montar(PACOTE, evt)
      expect(items.map(it => it.kind)).toEqual(['claudinei_message', 'assistant_text', 'user_text', 'assistant_text'])
      // O servidor calcula a chave do texto cru que mandou (`sendAsClaudinei`).
      const t1 = turn(PACOTE, { origin: 'claudinei' })
      const t2 = turn('agora b')
      expect(placed(items, [t1, t2])).toEqual([[t1.id, 0, 1], [t2.id, 2, 3]])
      expect(occurrenceOf(items, 0)).toEqual({ key: t1.key, occurrence: 0 })
    })

    it.each(formatos)('com a nota do desfazer na frente do pacote, a chave é a mesma do servidor (%s)', (_nome, evt) => {
      const enviado = withNote(CONVERSATION_REWOUND_NOTE, PACOTE)
      const items = montar(enviado, evt)
      expect(items.map(it => it.kind)).toEqual(['claudinei_message', 'claudinei_message', 'assistant_text', 'user_text', 'assistant_text'])
      // `turnKey(final)` no tracker: o texto com a nota, que a própria chave tira.
      const t1 = turn(enviado, { origin: 'claudinei' })
      const t2 = turn('agora b')
      expect(placed(items, [t1, t2])).toEqual([[t1.id, 1, 2], [t2.id, 3, 4]])
    })

    it.each(formatos)('OpenCode com a cópia recusada: o pacote vai junto da pergunta dentro da sessão, e o turno casa pelo pedido (%s)', (_nome, evt) => {
      const items = montar(PACOTE, evt)
      // O tracker só viu o que o operador digitou; o pacote foi posto na frente pela sessão.
      const t1 = turn('faça a')
      const t2 = turn('agora b')
      expect(placed(items, [t1, t2])).toEqual([[t1.id, 0, 1], [t2.id, 2, 3]])
    })
  })

  it('a mensagem do meio do turno, relida do histórico, casa com o turno dela, mesmo com texto repetido', () => {
    const evt = (text: string, pos: number, midTurn = false): ClaudeEvent =>
      ({ kind: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, raw: {}, pos, ...(midTurn ? { midTurn } : {}) }) as ClaudeEvent
    let items: ChatItem[] = []
    for (const e of [evt('continue', 10), evt('continue', 30, true), evt('continue', 50)]) items = [...applyEvent(items, e), reply('r')]
    const [a, meio, c] = [turn('continue'), turn('continue', { midTurn: true }), turn('continue')]
    expect(placed(items, [a, meio, c])).toEqual([[a.id, 0, 1], [meio.id, 2, 3], [c.id, 4, 5]])
    expect([0, 2, 4].map((i) => editTargetOf(items, [a, meio, c], i))).toEqual([
      { turnId: a.id, text: 'continue', occurrence: 2 }, { turnId: meio.id, text: 'continue', occurrence: 1 }, { turnId: c.id, text: 'continue', occurrence: 0 },
    ])
  })

  it('ordena os turnos pelo id mesmo se vierem fora de ordem', () => {
    const items = [user('x'), reply('1'), user('x'), reply('2')]
    const a = turn('x')
    const b = turn('x')
    expect(placed(items, [b, a])).toEqual([[a.id, 0, 1], [b.id, 2, 3]])
  })
})

describe('occurrenceOf', () => {
  it('occurrenceOf conta de trás para frente', () => {
    const items: ChatItem[] = [
      user('continue'), reply('a'),
      { kind: 'task_message', from: 'Outro', text: 'continue' }, reply('b'),
      user('outra'), user('continue'),
      { kind: 'user_text', text: 'continue', fromSubagent: true, parentId: 'p' },
    ]
    expect(occurrenceOf(items, 5)).toEqual({ key: 'continue', occurrence: 0 })
    expect(occurrenceOf(items, 2)).toEqual({ key: 'continue', occurrence: 1 })
    expect(occurrenceOf(items, 0)).toEqual({ key: 'continue', occurrence: 2 })
    expect(occurrenceOf(items, 4)).toEqual({ key: 'outra', occurrence: 0 })
  })
})
