import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import i18n from '../i18n'
import { dayLabel, durationLabel, fullLabel, timeLabel, timeline } from '../chat/times'
import { groupActions } from '../chat/grouping'
import { applyEvent, applyEventInto } from '../chat/applyEvent'
import { mergeOlder, mergeTail, reconcileByKey, reducePage } from '../chat/reconcile'
import { applySideMessage, useSideStore } from '../branch/sideStore'
import { useStore } from '../store'
import type { ChatItem, ClaudeEvent } from '../types'

/** Hora local do aparelho: os testes valem em qualquer fuso. */
const em = (dia: number, h: number, m = 0, s = 0) => new Date(2026, 11, dia, h, m, s).getTime()

const pedido = (at?: number, extra: object = {}): ChatItem => ({ kind: 'user_text', text: 'faz', ...(at !== undefined ? { at } : {}), ...extra })
const fala = (at?: number, extra: object = {}): ChatItem => ({ kind: 'assistant_text', text: 'feito', ...(at !== undefined ? { at } : {}), ...extra })
const acao = (at?: number): ChatItem => ({ kind: 'tool_call', id: `t${at}`, name: 'Bash', input: {}, result: 'ok', ...(at !== undefined ? { at } : {}) })
const nota = (at?: number): ChatItem => ({ kind: 'system_note', text: 'tarefa terminou', ...(at !== undefined ? { at } : {}) })

/** Como vem do histórico: cada item com a chave confirmada. O que já tem chave (o ao vivo) fica como está. */
const doHistorico = (items: ChatItem[]) => items.map((it, i): ChatItem => (it.key ? it : { ...it, key: `p${i}` }))
/** `fim`: até quando os turnos já acabaram; `Infinity` é o terminal parado, NaN o que trabalha sem carimbo. */
const linha = (items: ChatItem[], fim = Infinity, fromStart = true) => timeline(groupActions(items, fim !== Infinity), items, fim, fromStart)
const dias = (items: ChatItem[], fromStart = true) => [...linha(items, Infinity, fromStart).days]
const duracoes = (items: ChatItem[], fim = Infinity) => [...linha(doHistorico(items), fim).took]

describe('as linhas de dia', () => {
  it('um dia só: uma linha, antes do primeiro nó', () => {
    expect(dias([pedido(em(22, 9)), fala(em(22, 10)), pedido(em(22, 23, 59, 59))])).toEqual([[0, em(22, 9)]])
  })

  it('cada troca de dia ganha a sua', () => {
    expect(dias([pedido(em(19, 9)), fala(em(19, 10)), pedido(em(21, 0, 0, 0)), fala(em(22, 8))]))
      .toEqual([[0, em(19, 9)], [2, em(21, 0)], [3, em(22, 8)]])
  })

  it('item sem hora no meio não abre nem repete linha', () => {
    expect(dias([pedido(), fala(em(21, 10)), fala(), fala(em(21, 11)), fala(), pedido(em(22, 9))]))
      .toEqual([[1, em(21, 10)], [5, em(22, 9)]])
    expect(dias([pedido(), fala()])).toEqual([])
  })

  it('grupo de ações que atravessa a meia-noite: a linha sai antes do nó seguinte', () => {
    const items = [pedido(em(21, 23, 50)), acao(em(21, 23, 55)), acao(em(21, 23, 59)), acao(em(22, 0, 3)), fala(em(22, 0, 5))]
    const nodes = groupActions(items, false)
    expect(nodes.map((n) => n.kind)).toEqual(['item', 'group', 'item'])
    expect([...timeline(nodes, items, Infinity, true).days]).toEqual([[0, em(21, 23, 50)], [2, em(22, 0, 5)]])
  })

  it('a mensagem que esperou na fila guarda a hora em que foi mandada, e não abre linha de dia', () => {
    const items = [pedido(em(22, 23, 50)), acao(em(23, 0, 1)), pedido(em(22, 23, 59), { midTurn: true }), fala(em(23, 0, 3)), pedido(em(24, 8))]
    expect(dias(items).map(([, at]) => new Date(at).getDate())).toEqual([22, 23, 24])
  })

  it('registros copiados depois de uma compactação: a página antiga não tira as linhas que já estavam na tela', () => {
    const copias = [fala(em(21, 9)), fala(em(22, 9)), fala(em(23, 9))]
    const naTela = [fala(em(20, 9)), ...copias]
    const comAntiga = [fala(em(21, 9)), fala(em(22, 9)), ...naTela]
    const linhasDe = (items: ChatItem[]) => dias(items, false).map(([i]) => items[i])
    expect(linhasDe(naTela)).toEqual(copias)
    expect(linhasDe(comAntiga)).toEqual(expect.arrayContaining(copias))
  })

  it('no grupo vale o primeiro item com hora', () => {
    expect(dias([acao(), acao(em(21, 9)), acao(em(21, 10))])).toEqual([[0, em(21, 9)]])
  })

  it('com histórico por carregar acima, a primeira com hora fica sem linha; as trocas seguintes a têm', () => {
    const tela = [pedido(), fala(em(21, 9)), fala(em(21, 10)), pedido(em(22, 9))]
    expect(dias(tela, false)).toEqual([[3, em(22, 9)]])
    expect(dias(tela, true)).toEqual([[1, em(21, 9)], [3, em(22, 9)]])
    expect(dias([pedido(em(22, 9))], false)).toEqual([])
  })

  it('página antiga: a antiga primeira só ganha a linha se o dia muda nela; a nova primeira, se é o começo da conversa', () => {
    const tela = [pedido(em(22, 9)), fala(em(22, 10))]
    const mesmoDia = [pedido(em(22, 7)), fala(em(22, 8)), ...tela]
    const outroDia = [pedido(em(21, 7)), fala(em(21, 8)), ...tela]
    expect(dias(mesmoDia, false)).toEqual([])
    expect(dias(mesmoDia, true)).toEqual([[0, em(22, 7)]])
    expect(dias(outroDia, false)).toEqual([[2, em(22, 9)]])
    expect(dias(outroDia, true)).toEqual([[0, em(21, 7)], [2, em(22, 9)]])
  })

  it('hora impossível conta como nenhuma', () => {
    expect(dias([pedido(1e300), fala(NaN), fala(em(22, 9))])).toEqual([[2, em(22, 9)]])
  })
})

describe('a duração do turno', () => {
  it('turno com três textos: só o último a leva', () => {
    const items = [pedido(em(22, 9)), fala(em(22, 9, 1)), acao(em(22, 9, 2)), fala(em(22, 9, 3)), fala(em(22, 9, 9))]
    expect(duracoes(items)).toEqual([[4, 9 * 60_000]])
  })

  it('cada trecho tem a sua, e o que vem antes da primeira mensagem conhecida não tem', () => {
    const items = [fala(em(22, 8)), pedido(em(22, 9)), fala(em(22, 9, 2)), pedido(em(22, 10)), fala(em(22, 10, 5))]
    expect(duracoes(items)).toEqual([[2, 2 * 60_000], [4, 5 * 60_000]])
  })

  it('abrem trecho: comando, tarefa, agendamento, mensagem do Claudinei e aviso de segundo plano', () => {
    const abre: ChatItem[] = [
      { kind: 'local_command', command: '/x' }, { kind: 'task_message', from: 'A', text: 'x' },
      { kind: 'scheduled_message', name: 'A', run: 1, text: 'x' }, { kind: 'claudinei_message', reason: 'restart', text: 'x' }, nota(),
    ]
    for (const it of abre) {
      const items = [pedido(em(22, 9)), fala(em(22, 9, 1)), { ...it, at: em(22, 12) } as ChatItem, fala(em(22, 12, 3))]
      expect(duracoes(items), it.kind).toEqual([[1, 60_000], [3, 3 * 60_000]])
    }
  })

  it('o `!comando` não abre trecho: quem o roda é o Claudinei, nem com caminho absoluto', () => {
    for (const command of ['ls -la', '/bin/ls', '/bin/ls -la /tmp']) {
      const items = [pedido(em(22, 9)), fala(em(22, 9, 1)), { kind: 'local_command', command, at: em(22, 9, 2) } as ChatItem, fala(em(22, 9, 4))]
      expect(duracoes(items), command).toEqual([[3, 4 * 60_000]])
    }
  })

  it('texto ao vivo não a recebe, nem com o turno encerrado; confirmado, recebe', () => {
    const vivo = [pedido(em(22, 9), { key: 'p1' }), fala(em(22, 9, 9), { key: 'l7' })]
    expect(duracoes(vivo)).toEqual([])
    expect([...linha([pedido(em(22, 9)), fala(em(22, 9, 9))]).took], 'sem chave é ao vivo').toEqual([])
    // A mensagem no meio do turno fecha o trecho, mas o turno não acabou: a resposta dele ainda é ao vivo.
    expect(duracoes([...vivo, pedido(em(22, 9, 10), { key: 'l8' })], em(22, 9, 9))).toEqual([])
    // A parte confirmada antes dela não herda a duração.
    expect(duracoes([pedido(em(22, 9)), fala(em(22, 9, 1)), fala(em(22, 9, 9), { key: 'l7' })])).toEqual([])
    expect(duracoes([vivo[0], { ...vivo[1], key: 'p2' }])).toEqual([[1, 9 * 60_000]])
  })

  it('hora impossível não vira duração', () => {
    expect(duracoes([pedido(em(22, 9)), fala(1e300)])).toEqual([])
    expect(duracoes([pedido(-1e300), fala(em(22, 9))])).toEqual([])
  })

  it('mensagem ou aviso no meio do turno abre trecho, mas o que ficou para trás só conta quando o turno acaba', () => {
    const anterior = [pedido(em(22, 8)), fala(em(22, 8, 5))]
    for (const meio of [pedido(em(22, 9, 5)), nota(em(22, 9, 5))]) {
      // Relida no meio do turno: o texto parcial já tem a chave do histórico.
      const items = [...anterior, pedido(em(22, 9)), fala(em(22, 9, 1)), meio, fala(em(22, 9, 6))]
      for (const ate of [5, 6]) expect(duracoes(items.slice(0, ate), em(22, 8, 5)), `${meio.kind} ${ate}`).toEqual([[1, 5 * 60_000]])
      expect(duracoes(items), meio.kind).toEqual([[1, 5 * 60_000], [3, 60_000], [5, 60_000]])
    }
  })

  it('o que o histórico diz que entrou no meio do turno não o divide: uma duração só, do pedido à última resposta', () => {
    const meio = { midTurn: true as const }
    for (const it of [pedido(em(22, 9, 5), meio), { ...nota(em(22, 9, 5)), ...meio } as ChatItem]) {
      const items = [pedido(em(22, 9)), fala(em(22, 9, 1)), it, fala(em(22, 9, 6)), pedido(em(22, 10)), fala(em(22, 10, 2))]
      expect(duracoes(items), it.kind).toEqual([[3, 6 * 60_000], [5, 2 * 60_000]])
      expect(duracoes(items.slice(0, 4), em(22, 8)), it.kind).toEqual([])
    }
  })

  it('turno em andamento não tem duração; o encerrado que ainda é o último trecho tem', () => {
    const items = [pedido(em(22, 9)), fala(em(22, 9, 1))]
    expect(duracoes(items, em(22, 8, 5))).toEqual([])
    // O status `working` chegou antes da mensagem que abriu o turno novo.
    expect(duracoes(items, em(22, 9, 1))).toEqual([[1, 60_000]])
  })

  it('o carimbo do banco é de segundos inteiros: o texto do mesmo segundo ainda é do turno que acabou', () => {
    const items = (ms: number) => [pedido(em(22, 9)), fala(em(22, 9, 1) + ms), pedido(em(22, 10))]
    for (const ms of [0, 999, 1000]) expect(duracoes(items(ms), em(22, 9, 1)), String(ms)).toEqual([[1, 60_000 + ms]])
    expect(duracoes(items(1001), em(22, 9, 1))).toEqual([])
  })

  it('trabalhando sem carimbo: vale o trecho que outro já fechou; o último, aberto, não', () => {
    const items = [pedido(em(22, 9)), fala(em(22, 9, 1)), pedido(em(22, 10)), fala(em(22, 10, 5)), pedido(em(22, 11)), fala(em(22, 11, 2))]
    expect(duracoes(items, NaN)).toEqual([[1, 60_000], [3, 5 * 60_000]])
    expect(duracoes(items.slice(0, 5), NaN)).toEqual([[1, 60_000], [3, 5 * 60_000]])
    expect(duracoes(items.slice(0, 4), NaN)).toEqual([[1, 60_000]])
    // Só o confirmado pelo histórico, como sempre.
    expect(duracoes([items[0], { ...items[1], key: 'l7' }, items[2]], NaN)).toEqual([])
  })

  it('não abrem trecho: texto do motor, marca de interrupção, notas do desfazer e raciocínio', () => {
    const nao: ChatItem[] = [
      { kind: 'user_text', text: 'skill', fromEngine: true }, { kind: 'user_text', text: '[Request interrupted by user]' },
      { kind: 'claudinei_message', reason: 'files_reverted', text: 'x' }, { kind: 'claudinei_message', reason: 'conversation_rewound', text: 'x' },
      { kind: 'thinking', text: 'hum' }, { kind: 'command_output', text: 'saída' },
    ]
    for (const it of nao) {
      const items = [pedido(em(22, 9)), fala(em(22, 9, 1)), { ...it, at: em(22, 9, 2) } as ChatItem, fala(em(22, 9, 4))]
      expect(duracoes(items), JSON.stringify(it)).toEqual([[3, 4 * 60_000]])
    }
  })

  it('turno interrompido: uma duração só, na última parte que saiu', () => {
    const items = [
      pedido(em(22, 9)), fala(em(22, 9, 1)), fala(em(22, 9, 2)), acao(em(22, 9, 3)),
      { kind: 'user_text', text: '[Request interrupted by user]', at: em(22, 9, 4) } as ChatItem,
      pedido(em(22, 11)), fala(em(22, 11, 1)),
    ]
    expect(duracoes(items)).toEqual([[2, 2 * 60_000], [6, 60_000]])
    // Interrompido antes de qualquer texto: nada a dizer.
    expect(duracoes([pedido(em(22, 9)), acao(em(22, 9, 3)), pedido(em(22, 11))])).toEqual([])
  })

  it('subagente não abre nem fecha trecho', () => {
    const sub = { fromSubagent: true, parentId: 'a1' }
    const items = [pedido(em(22, 9)), fala(em(22, 9, 1)), pedido(em(22, 9, 2), sub), fala(em(22, 9, 30), sub)]
    expect(duracoes(items)).toEqual([[1, 60_000]])
  })

  it('sem uma das horas, ou abaixo de 1 s (relógios desencontrados inclusive), não há duração', () => {
    expect(duracoes([pedido(), fala(em(22, 9))])).toEqual([])
    expect(duracoes([pedido(em(22, 9)), fala()])).toEqual([])
    expect(duracoes([pedido(em(22, 9)), fala(em(22, 9) + 999)])).toEqual([])
    expect(duracoes([pedido(em(22, 9)), fala(em(22, 8, 59))])).toEqual([])
    expect(duracoes([pedido(em(22, 9)), fala(em(22, 9) + 1000)])).toEqual([[1, 1000]])
  })
})

describe('os rótulos', () => {
  afterEach(() => { void i18n.changeLanguage('pt-BR') })
  const agora = em(22, 15)
  const rotulo = async (lng: string, at: number) => { await i18n.changeLanguage(lng); return dayLabel(at, lng, agora, i18n.t) }

  it('a hora: 24 h em pt-BR e es, 12 h em en', () => {
    const t = em(22, 14, 32, 5)
    expect(timeLabel(t, 'pt-BR')).toBe('14:32')
    expect(timeLabel(t, 'es')).toBe('14:32')
    expect(timeLabel(t, 'en')).toBe('2:32 PM')
    expect(timeLabel(em(22, 0, 7), 'pt-BR')).toBe('00:07')
    expect(timeLabel(em(22, 9, 7), 'es')).toBe('09:07')
  })

  it('número que o `Date` não aceita: rótulo vazio, sem erro', () => {
    for (const at of [NaN, Infinity, 8.64e15 + 1, -1e300]) {
      expect(timeLabel(at, 'pt-BR'), String(at)).toBe('')
      expect(fullLabel(at, 'pt-BR'), String(at)).toBe('')
    }
    expect(timeLabel(8.64e15, 'pt-BR')).not.toBe('')
  })

  it('a data completa traz o dia, o ano e os segundos', () => {
    const t = em(22, 14, 32, 5)
    expect(fullLabel(t, 'pt-BR')).toMatch(/22 de dezembro de 2026.*14:32:05/)
    expect(fullLabel(t, 'es')).toMatch(/22 de diciembre de 2026.*14:32:05/)
    expect(fullLabel(t, 'en')).toMatch(/December 22, 2026.*2:32:05 PM/)
  })

  it('o dia: hoje, ontem ou o dia da semana, nas 3 línguas', async () => {
    expect(await rotulo('pt-BR', em(22, 0))).toBe('Hoje, 22 de dezembro')
    expect(await rotulo('pt-BR', em(21, 23, 59))).toBe('Ontem, 21 de dezembro')
    expect(await rotulo('pt-BR', em(19, 9))).toBe('sábado, 19 de dezembro')
    expect(await rotulo('en', em(22, 0))).toBe('Today, December 22')
    expect(await rotulo('en', em(21, 9))).toBe('Yesterday, December 21')
    expect(await rotulo('en', em(19, 9))).toBe('Saturday, December 19')
    expect(await rotulo('es', em(22, 0))).toBe('Hoy, 22 de diciembre')
    expect(await rotulo('es', em(21, 9))).toBe('Ayer, 21 de diciembre')
    expect(await rotulo('es', em(19, 9))).toBe('sábado, 19 de diciembre')
  })

  it('outro ano entra no rótulo', async () => {
    const t = new Date(2025, 11, 19, 9).getTime()
    expect(await rotulo('pt-BR', t)).toBe('sexta-feira, 19 de dezembro de 2025')
    expect(await rotulo('en', t)).toBe('Friday, December 19, 2025')
    expect(await rotulo('es', t)).toBe('viernes, 19 de diciembre de 2025')
  })

  it('a duração arredonda para baixo e troca de unidade', () => {
    expect(durationLabel(999)).toBe('0 s')
    expect(durationLabel(59_000)).toBe('59 s')
    expect(durationLabel(60_000)).toBe('1 min')
    expect(durationLabel(59 * 60_000 + 40_000)).toBe('59 min')
    expect(durationLabel(3_600_000)).toBe('1 h')
    expect(durationLabel(72 * 60_000)).toBe('1 h 12 min')
  })

  it('o formatador é criado uma vez por língua', () => {
    timeLabel(agora, 'pt-BR')
    const novo = vi.spyOn(Intl, 'DateTimeFormat')
    for (let i = 0; i < 50; i++) { timeLabel(agora + i, 'pt-BR'); fullLabel(agora + i, 'pt-BR'); dayLabel(agora, 'pt-BR', agora, i18n.t) }
    expect(novo).not.toHaveBeenCalled()
    novo.mockRestore()
  })
})

describe('a hora chega aos itens', () => {
  const T = em(22, 14, 32)
  const bloco = (text: string) => ({ type: 'text', text })
  const usuario = (text: string, extra: object = {}): ClaudeEvent => ({ kind: 'user', message: { role: 'user', content: [bloco(text)] }, raw: {}, ...extra })
  const agente = (text: string, extra: object = {}): ClaudeEvent => ({ kind: 'assistant', message: { role: 'assistant', content: [bloco(text)] }, raw: {}, ...extra })

  it('todos os itens do evento levam o `at`; sem ele, o campo não existe', () => {
    const varios: ClaudeEvent = { kind: 'assistant', at: T, raw: {}, message: { role: 'assistant', content: [
      { type: 'thinking', thinking: 'hum' }, bloco('vou ver'), { type: 'tool_use', id: 't1', name: 'Bash', input: {} },
    ] } }
    const items: ChatItem[] = []
    applyEventInto(items, varios)
    applyEventInto(items, usuario('oi <task-notification><summary>fim</summary></task-notification>', { at: T + 1 }))
    applyEventInto(items, { kind: 'system', subtype: 'message_error', raw: { message: 'caiu' }, at: T + 2 })
    applyEventInto(items, { kind: 'system', subtype: 'compact_boundary', raw: {}, at: T + 3 })
    expect(items.map((it) => [it.kind, it.at])).toEqual([
      ['thinking', T], ['assistant_text', T], ['tool_call', T], ['user_text', T + 1], ['system_note', T + 1],
      ['command_output', T + 2], ['compact_boundary', T + 3],
    ])
    expect(applyEvent([], agente('oi'))[0]).not.toHaveProperty('at')
  })

  it('o resultado da ferramenta não troca a hora da chamada', () => {
    const items: ChatItem[] = []
    applyEventInto(items, { kind: 'assistant', at: T, raw: {}, message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } })
    applyEventInto(items, { kind: 'user', at: T + 9000, raw: {}, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ result: 'ok', at: T })
  })

  it('ao vivo confirmado pelo histórico: um item só, com a hora do histórico', () => {
    const vivo: ChatItem[] = [{ kind: 'user_text', text: 'faz', key: 'l1', at: T }, { kind: 'assistant_text', text: 'feito', key: 'l2', at: T + 5000 }]
    const { items, renamed } = reconcileByKey(vivo, reducePage([usuario('faz', { pos: 10, at: T + 300 }), agente('feito', { pos: 20, at: T + 4700 })]).items)
    expect(items.map((it) => [it.key, it.at])).toEqual([['p10', T + 300], ['p20', T + 4700]])
    expect(renamed).toEqual({ l1: 'p10', l2: 'p20' })
  })

  it('confirmado que não mudou continua o mesmo objeto; o ao vivo sem par guarda a hora dele', () => {
    const pagina = () => reducePage([usuario('faz', { pos: 10, at: T }), agente('feito', { pos: 20, at: T + 1000 })]).items
    const tela = [...pagina(), { kind: 'user_text', text: 'mais uma', key: 'l3', at: T + 9000 } as ChatItem]
    const { items } = reconcileByKey(tela, pagina())
    expect(items[0]).toBe(tela[0])
    expect(items[1]).toBe(tela[1])
    expect(items[2]).toBe(tela[2])
  })

  it('página antiga no topo não mexe nos objetos que já estavam na tela', () => {
    const tela = reducePage([usuario('faz', { pos: 100, at: T })]).items
    const { items } = mergeOlder(tela, { events: [usuario('antes', { pos: 10, at: T - 5000 })], before: 10, atStart: true }, {})
    expect(items.map((it) => it.at)).toEqual([T - 5000, T])
    expect(items[1]).toBe(tela[0])
  })
})

/**
 * Uma tarefa em segundo plano termina e o CLI abre um turno sozinho. Ao vivo, o
 * aviso é um evento `system`; no transcript, uma mensagem com `<task-notification>`.
 */
describe('o turno aberto pelo aviso de tarefa em segundo plano', () => {
  const bloco = (text: string) => [{ type: 'text', text }]
  const RESUMO = 'Background command "npm run build && echo ok" completed (exit code 0)'
  const historico: ClaudeEvent[] = [
    { kind: 'user', pos: 10, at: em(22, 9), message: { role: 'user', content: bloco('compila em segundo plano') }, raw: {} },
    { kind: 'assistant', pos: 20, at: em(22, 9, 9), message: { role: 'assistant', content: bloco('disparei') }, raw: {} },
    { kind: 'user', pos: 30, at: em(22, 10, 30), raw: {}, message: { role: 'user', content:
      `<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>${RESUMO.replace('&&', '&amp;&amp;')}</summary>\n</task-notification>` } },
    { kind: 'assistant', pos: 40, at: em(22, 10, 31), message: { role: 'assistant', content: bloco('compilou') }, raw: {} },
  ]
  const aviso: ClaudeEvent = { kind: 'system', subtype: 'task_notification', at: em(22, 10, 30), raw: {
    type: 'system', subtype: 'task_notification', task_id: 'b1', tool_use_id: 't1', status: 'completed', output_file: '/tmp/b1.output', summary: RESUMO } }

  it('nos quatro momentos: a primeira resposta guarda os 9 min; a nova só diz 1 min depois de confirmada', () => {
    const took = (items: ChatItem[], fim = Infinity) =>
      [...linha(items, fim).took].map(([i, ms]) => [(items[i] as { text: string }).text, ms / 60_000])
    // 1. O primeiro turno acabou e já foi relido.
    let items = reducePage(historico.slice(0, 2)).items
    expect(took(items)).toEqual([['disparei', 9]])
    // 2. O turno do aviso está rodando; o carimbo é o do fim do primeiro.
    items = applyEvent(items, aviso)
    items = applyEvent(items, { ...historico[3], pos: undefined } as ClaudeEvent)
    expect(items.map((it) => it.kind)).toEqual(['user_text', 'assistant_text', 'system_note', 'assistant_text'])
    expect(took(items, em(22, 9, 9))).toEqual([['disparei', 9]])
    // 3. Acabou, e a releitura ainda não chegou.
    expect(took(items)).toEqual([['disparei', 9]])
    // 4. Relido: o aviso ao vivo casa com o do transcript, sem repetir.
    items = mergeTail(items, { events: historico, before: 10, atStart: true }, {}).items
    expect(items.map((it) => it.key)).toEqual(['p10', 'p20', 'p30', 'p40'])
    expect(took(items)).toEqual([['disparei', 9], ['compilou', 1]])
  })
})

describe('o que nasce na tela usa o relógio do aparelho', () => {
  const T = em(22, 14, 32)
  beforeEach(() => {
    useStore.setState({ chat: {}, sessions: {}, unread: {}, streaming: {} })
    vi.spyOn(Date, 'now').mockReturnValue(T)
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('mensagem enviada, item local e saída do !comando', () => {
    const st = useStore.getState
    st().addLocalUserText('s', 'oi')
    st().addLocalItem('s', { kind: 'local_command', command: 'ls' })
    st().addLocalItem('s', { kind: 'command_output', text: 'x', at: T - 7 })
    st().applyWsMessage({ type: 'shell_result', localId: 's', output: 'a.txt', isError: false })
    expect(st().chat.s.map((it) => it.at)).toEqual([T, T, T - 7, T])
  })

  it('erro da lateral: ao vivo, a hora da chegada', () => {
    const side = { id: 's1', projectId: 1, engine: 'claude', status: 'idle' }
    useSideStore.setState({ sides: {}, replaceAsk: null, appendRequest: null, readAt: {} })
    applySideMessage({ type: 'side_state', projectId: 1, engine: 'claude', side })
    applySideMessage({ type: 'side_event', projectId: 1, engine: 'claude', sideId: 's1',
      event: { kind: 'result', subtype: 'error', isError: true, resultText: 'morreu', costUsd: 0, raw: {} } })
    expect(useSideStore.getState().sides['1:claude'].items).toEqual([expect.objectContaining({ kind: 'command_output', at: T })])
  })
})
