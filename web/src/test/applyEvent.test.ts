import { describe, it, expect } from 'vitest'
import { applyEvent as applyEventComChave } from '../chat/applyEvent'
import { TASK_CONTRACT } from '../../../shared/task-contract'
import type { ChatItem, ClaudeEvent } from '../types'
import { attachTurns } from '../undo/attachTurns'
import { CONVERSATION_REWOUND_NOTE, filesRevertedNote, turnKey, withNote, type TurnDto } from '../../../shared/undo'

/**
 * Aqui interessa o conteúdo dos itens; as chaves (`l<n>` vêm de um contador do
 * módulo) têm os testes delas em history-pages.test.ts. A `turnKey` do cartão
 * da ⇄ tem os testes dela no fim do bloco do pacote e em undo-attach.test.ts.
 */
const applyEventComTurnKey = (items: ChatItem[], evt: ClaudeEvent): ChatItem[] => {
  const out = applyEventComChave(items, evt)
  return out === items ? items : out.map(({ key: _key, ...it }) => it as ChatItem)
}
const applyEvent = (items: ChatItem[], evt: ClaudeEvent): ChatItem[] => {
  const out = applyEventComTurnKey(items, evt)
  return out === items ? items : out.map((it) => {
    if (it.kind !== 'claudinei_message' || it.reason !== 'handoff') return it
    const { turnKey: _turnKey, ...rest } = it
    return rest
  })
}

const assistantEvt = (content: object[], raw: unknown = {}): ClaudeEvent =>
  ({ kind: 'assistant', message: { role: 'assistant', content }, raw }) as ClaudeEvent

describe('applyEvent', () => {
  it('texto do assistente vira assistant_text', () => {
    const out = applyEvent([], assistantEvt([{ type: 'text', text: 'olá!' }]))
    expect(out).toEqual([{ kind: 'assistant_text', text: 'olá!' }])
  })

  it('thinking vira item thinking', () => {
    const out = applyEvent([], assistantEvt([{ type: 'thinking', thinking: 'hmm' }]))
    expect(out).toEqual([{ kind: 'thinking', text: 'hmm' }])
  })

  it('tool_use vira tool_call e tool_result preenche o resultado', () => {
    let items: ChatItem[] = []
    items = applyEvent(items, assistantEvt([{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }]))
    expect(items[0]).toMatchObject({ kind: 'tool_call', id: 't1', name: 'Bash' })
    items = applyEvent(items, {
      kind: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'arquivos...' }] },
      raw: {},
    } as ClaudeEvent)
    expect(items[0]).toMatchObject({ kind: 'tool_call', id: 't1', result: 'arquivos...' })
  })

  it('user com texto (histórico) vira user_text', () => {
    const out = applyEvent([], {
      kind: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'faça X' }] },
      raw: {},
    } as ClaudeEvent)
    expect(out).toEqual([{ kind: 'user_text', text: 'faça X' }])
  })

  it('result não adiciona nada ao chat (sem separador de turno)', () => {
    const prev = [{ kind: 'assistant_text', text: 'oi' }] as any
    const out = applyEvent(prev, { kind: 'result', subtype: 'success', isError: false, resultText: 'ok', costUsd: 0.01, raw: {} } as ClaudeEvent)
    expect(out).toEqual(prev)
  })

  it('init, system e raw são ignorados', () => {
    for (const evt of [
      { kind: 'init', sessionId: 's', model: 'm', raw: {} },
      { kind: 'system', subtype: 'thinking_tokens', raw: {} },
      { kind: 'raw', raw: {} },
    ] as ClaudeEvent[]) {
      expect(applyEvent([], evt)).toEqual([])
    }
  })

  it('evento assistant com parent_tool_use_id marca itens como fromSubagent', () => {
    const out = applyEvent(
      [],
      assistantEvt([{ type: 'text', text: 'trabalho do subagente' }], { parent_tool_use_id: 'toolu_x' }),
    )
    expect(out).toEqual([{ kind: 'assistant_text', text: 'trabalho do subagente', fromSubagent: true, parentId: 'toolu_x' }])
  })

  it('evento assistant sem parent_tool_use_id não marca fromSubagent', () => {
    const out = applyEvent([], assistantEvt([{ type: 'text', text: 'olá!' }]))
    expect(out).toEqual([{ kind: 'assistant_text', text: 'olá!' }])
    expect((out[0] as any).fromSubagent).toBeFalsy()
  })

  it('tool_use dentro de um evento assistant de subagente vira tool_call com fromSubagent', () => {
    const out = applyEvent(
      [],
      assistantEvt(
        [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }],
        { parent_tool_use_id: 'toolu_x' },
      ),
    )
    expect(out[0]).toMatchObject({ kind: 'tool_call', id: 't1', name: 'Bash', fromSubagent: true })
  })

  it('tool_result com is_error marca o tool_call como falho', () => {
    let items: ChatItem[] = []
    items = applyEvent(items, assistantEvt([{ type: 'tool_use', id: 't9', name: 'Bash', input: { command: 'x' } }]))
    items = applyEvent(items, {
      kind: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't9', content: 'comando falhou', is_error: true }] },
      raw: {},
    } as ClaudeEvent)
    expect(items[0]).toMatchObject({ kind: 'tool_call', id: 't9', result: 'comando falhou', isError: true })
  })
})

describe('mensagens de sistema/terminal do lado do usuário (tags cruas do transcript)', () => {
  const userEvt = (text: string): ClaudeEvent =>
    ({ kind: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, raw: {} }) as ClaudeEvent

  it('caveat de comando local é descartado por inteiro', () => {
    const out = applyEvent([], userEvt(
      '<local-command-caveat>Caveat: The messages below were generated by the user while running local commands.</local-command-caveat>',
    ))
    expect(out).toEqual([])
  })

  it('slash command (/exit) vira chip local_command', () => {
    const out = applyEvent([], userEvt(
      '<command-name>/exit</command-name>\n            <command-message>exit</command-message>\n            <command-args></command-args>',
    ))
    expect(out).toEqual([{ kind: 'local_command', command: '/exit' }])
  })

  it('slash command com args preserva os args', () => {
    const out = applyEvent([], userEvt(
      '<command-name>/model</command-name><command-message>model</command-message><command-args>opus</command-args>',
    ))
    expect(out).toEqual([{ kind: 'local_command', command: '/model', args: 'opus' }])
  })

  it('stdout de comando local vira command_output; vazio é descartado', () => {
    const out = applyEvent([], userEvt('<local-command-stdout>Catch you later!</local-command-stdout>'))
    expect(out).toEqual([{ kind: 'command_output', text: 'Catch you later!' }])
    expect(applyEvent([], userEvt('<local-command-stdout></local-command-stdout>'))).toEqual([])
  })

  it('stderr vira command_output com isError', () => {
    const out = applyEvent([], userEvt('<local-command-stderr>deu ruim</local-command-stderr>'))
    expect(out).toEqual([{ kind: 'command_output', text: 'deu ruim', isError: true }])
  })

  it('texto real + task-notification na mesma mensagem: user_text limpo + system_note com o summary', () => {
    const out = applyEvent([], userEvt(
      'Segue um outro exemplo:\n<task-notification>\n<task-id>bdj5ujof6</task-id>\n<status>completed</status>\n<summary>Background command "Confirma 2 ticks" completed (exit code 0)</summary>\n</task-notification>',
    ))
    expect(out).toEqual([
      { kind: 'user_text', text: 'Segue um outro exemplo:' },
      { kind: 'system_note', taskId: 'bdj5ujof6', status: 'completed', text: 'Background command "Confirma 2 ticks" completed (exit code 0)' },
    ])
  })

  it('system-reminder é removido do texto; mensagem só de reminder some', () => {
    const out = applyEvent([], userEvt('minha pergunta real<system-reminder>lembrete interno do harness</system-reminder>'))
    expect(out).toEqual([{ kind: 'user_text', text: 'minha pergunta real' }])
    expect(applyEvent([], userEvt('<system-reminder>só lembrete</system-reminder>'))).toEqual([])
  })

  it('texto comum do usuário continua passando intacto', () => {
    const out = applyEvent([], userEvt('mensagem normal sem tags'))
    expect(out).toEqual([{ kind: 'user_text', text: 'mensagem normal sem tags' }])
  })
})

describe('mensagem que entrou no meio do turno (midTurn, do transcript do Claude)', () => {
  const evt = (text: string, raw: object = {}): ClaudeEvent =>
    ({ kind: 'user', midTurn: true, message: { role: 'user', content: [{ type: 'text', text }] }, raw })

  it('cada item dela leva a marca, seja do operador, de outro terminal ou aviso', () => {
    expect(applyEvent([], evt('e o log?'))).toEqual([{ kind: 'user_text', text: 'e o log?', midTurn: true }])
    expect(applyEvent([], evt('[Task from Outro]: rode os testes'))).toMatchObject([{ kind: 'task_message', from: 'Outro', midTurn: true }])
    expect(applyEvent([], evt('olha\n<task-notification>\n<summary>acabou</summary>\n</task-notification>'))).toEqual([
      { kind: 'user_text', text: 'olha', midTurn: true }, { kind: 'system_note', text: 'acabou', midTurn: true },
    ])
    expect(applyEvent([], evt('recado', { isMeta: true }))).toEqual([{ kind: 'user_text', text: 'recado', fromEngine: true, midTurn: true }])
  })

  it('a mensagem comum não ganha a marca', () => {
    const [it] = applyEvent([], { ...evt('oi'), midTurn: undefined } as ClaudeEvent)
    expect(it).not.toHaveProperty('midTurn')
  })
})

/**
 * O mesmo aviso chega de dois jeitos: ao vivo, `system/task_notification` com o
 * `summary` num campo; no transcript, `<task-notification>` com ele escapado. Os
 * dois têm de dar o mesmo texto, que é por onde a releitura os casa.
 */
describe('aviso ao vivo de tarefa em segundo plano (system/task_notification)', () => {
  const aviso = (extra: object = {}): ClaudeEvent => ({ kind: 'system', subtype: 'task_notification', raw: {
    type: 'system', subtype: 'task_notification', task_id: 'b1', tool_use_id: 't1', status: 'completed', output_file: '/tmp/b1.output', ...extra } })
  const transcript = (summary?: string): ClaudeEvent => ({ kind: 'user', raw: {}, message: { role: 'user', content:
    `<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>t1</tool-use-id>\n<output-file>/tmp/b1.output</output-file>\n<status>completed</status>${summary === undefined ? '' : `\n<summary>${summary}</summary>`}\n</task-notification>` } })

  const identity = { taskId: 'b1', toolUseId: 't1', status: 'completed' }
  it('vira o mesmo system_note do transcript, com o texto sem escape', () => {
    const casos = [
      ['Background command "Confirma 2 ticks" completed (exit code 0)', 'Background command "Confirma 2 ticks" completed (exit code 0)'],
      ['Background command "a && b > c" failed', 'Background command "a &amp;&amp; b &gt; c" failed'],
      ['Agent "revisa &lt;div&gt;" completed', 'Agent "revisa &amp;lt;div&amp;gt;" completed'],
      ['  Agent "x" completed\n', '  Agent "x" completed\n'],
    ]
    for (const [vivo, escapado] of casos) {
      const nota = [{ kind: 'system_note', ...identity, text: vivo.trim() }]
      expect(applyEvent([], transcript(escapado))).toEqual(nota)
      if (!vivo.includes('&lt;')) expect(applyEvent([], aviso({ summary: vivo }))).toEqual(nota)
    }
    // A CLI pode mandar o campo já escapado: dá no mesmo.
    expect(applyEvent([], aviso({ summary: 'a &amp;&amp; b' }))).toEqual([{ kind: 'system_note', ...identity, text: 'a && b' }])
  })

  it('sem resumo aproveitável, o texto de reserva do transcript', () => {
    const [reserva] = applyEvent([], transcript())
    expect(reserva).toMatchObject({ kind: 'system_note', text: expect.stringMatching(/\S/) })
    expect(applyEvent([], transcript('  '))).toEqual([reserva])
    for (const extra of [{}, { summary: '' }, { summary: '  ' }, { summary: 7 }, { summary: null }]) {
      expect(applyEvent([], aviso(extra)), JSON.stringify(extra)).toEqual([reserva])
    }
    expect(applyEvent([], { kind: 'system', subtype: 'task_notification', raw: undefined })).toEqual([{ kind: 'system_note', text: (reserva as { text: string }).text }])
  })

  it('tarefa em primeiro plano (a chamada dela ainda espera o resultado): nada, e a lista é a mesma', () => {
    const chamada = assistantEvt([{ type: 'tool_use', id: 't1', name: 'Agent', input: {} }])
    const items = applyEventComChave([], chamada)
    expect(applyEventComChave(items, aviso({ summary: 'x' }))).toBe(items)
    // Em segundo plano a chamada volta na hora, com um resultado provisório.
    const solta = applyEventComChave(items, { kind: 'user', raw: {}, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '' }] } })
    expect(applyEventComChave(solta, aviso({ summary: 'x' })).map((it) => it.kind)).toEqual(['tool_call', 'system_note'])
    // Chamada numa página que ainda não veio: na dúvida, o aviso aparece.
    expect(applyEventComChave([], aviso({ summary: 'x' }))).toHaveLength(1)
  })

  it('tarefa de casa do CLI (`ambient`): nada, e a lista é a mesma', () => {
    const items: ChatItem[] = [{ kind: 'user_text', text: 'oi' }]
    expect(applyEventComChave(items, aviso({ summary: 'x', ambient: true }))).toBe(items)
    // Só o `true` a marca: o CLI manda `false` (ou nada) nas do agente.
    expect(applyEventComChave(items, aviso({ summary: 'x', ambient: false }))).toHaveLength(2)
  })

  it('tarefa aberta por um subagente: nada, mesmo em segundo plano', () => {
    const resultado: ClaudeEvent = { kind: 'user', raw: { parent_tool_use_id: 'a1' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '' }] } }
    const chamada = assistantEvt([{ type: 'tool_use', id: 't1', name: 'Bash', input: { run_in_background: true } }], { parent_tool_use_id: 'a1' })
    const items = applyEventComChave(applyEventComChave([], chamada), resultado)
    expect(items).toMatchObject([{ kind: 'tool_call', fromSubagent: true, result: '' }])
    expect(applyEventComChave(items, aviso({ summary: 'x' }))).toBe(items)
  })

  it('os outros eventos das tarefas seguem fora do chat', () => {
    const items: ChatItem[] = [{ kind: 'user_text', text: 'oi' }]
    for (const subtype of ['task_started', 'task_updated', 'task_progress', 'background_tasks_changed']) {
      expect(applyEventComChave(items, { kind: 'system', subtype, raw: { task_id: 'b1', summary: 'x' } }), subtype).toBe(items)
    }
  })
})

describe('mensagens de usuário geradas pela engine (isMeta/isCompactSummary)', () => {
  it('user com raw.isMeta vira user_text com fromEngine', () => {
    const items = applyEvent([], {
      kind: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'conteúdo injetado pela engine' }] },
      raw: { type: 'user', isMeta: true },
    } as never)
    expect(items).toEqual([{ kind: 'user_text', text: 'conteúdo injetado pela engine', fromEngine: true }])
  })

  it('user com raw.isCompactSummary vira user_text com fromEngine (e compactSummary)', () => {
    const items = applyEvent([], {
      kind: 'user',
      message: { role: 'user', content: 'This session is being continued…' },
      raw: { type: 'user', isCompactSummary: true },
    } as never)
    expect(items).toEqual([{ kind: 'user_text', text: 'This session is being continued…', fromEngine: true, compactSummary: true }])
  })

  // AO VIVO o CLI não manda isMeta: o mesmo conteúdo (skill, harness) chega marcado
  // como `isSynthetic`. Só o TRANSCRIPT usa isMeta — medido no stream-json do CLI
  // 2.1.223: idêntico texto de skill, ao vivo {isSynthetic:true} e no histórico
  // {isMeta:true}. Sem tratar os dois, a skill aparece como bolha do usuário até o
  // histórico recarregar.
  it('user com raw.isSynthetic vira user_text com fromEngine (caminho ao vivo)', () => {
    const items = applyEvent([], {
      kind: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'Base directory for this skill: /x' }] },
      raw: { type: 'user', isSynthetic: true },
    } as never)
    expect(items).toEqual([{ kind: 'user_text', text: 'Base directory for this skill: /x', fromEngine: true }])
  })

  it('user normal NÃO ganha fromEngine', () => {
    const items = applyEvent([], {
      kind: 'user',
      message: { role: 'user', content: 'oi' },
      raw: { type: 'user' },
    } as never)
    expect(items).toEqual([{ kind: 'user_text', text: 'oi' }])
  })
})

describe('erro da API da engine (isApiErrorMessage)', () => {
  it('assistant com raw.isApiErrorMessage vira assistant_text com isApiError', () => {
    const items = applyEvent([], {
      kind: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: 'API Error: 500 Internal server error' }] },
      raw: { type: 'assistant', isApiErrorMessage: true },
    } as never)
    expect(items).toEqual([{ kind: 'assistant_text', text: 'API Error: 500 Internal server error', isApiError: true }])
  })

  it('sem flag mas com prefixo "API Error:" também marca (caminho ao vivo)', () => {
    const items = applyEvent([], {
      kind: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: 'API Error: Server error mid-response. The response above may be incomplete' }] },
      raw: { type: 'assistant' },
    } as never)
    expect(items[0]).toMatchObject({ kind: 'assistant_text', isApiError: true })
  })

  it('assistant normal não ganha a marca', () => {
    const items = applyEvent([], {
      kind: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: 'tudo certo' }] },
      raw: { type: 'assistant' },
    } as never)
    expect(items).toEqual([{ kind: 'assistant_text', text: 'tudo certo' }])
  })
})

describe('task despachada de outro terminal ([Task from …])', () => {
  const evt = (text: string) => ({ kind: 'user', message: { role: 'user', content: text }, raw: { type: 'user' } })

  it('vira task_message com a origem separada do corpo', () => {
    const items = applyEvent([], evt('[Task from AIFinex - Frontend]: mude o sizing') as never)
    expect(items).toEqual([{ kind: 'task_message', from: 'AIFinex - Frontend', text: 'mude o sizing' }])
  })

  it('esconde o contrato fixo que o servidor anexa à entrega', () => {
    for (const tail of ['', '\n', '  \n\n']) {
      const items = applyEvent([], evt(`[Task from Origem]: faça X${TASK_CONTRACT}${tail}`) as never)
      expect(items).toMatchObject([{ kind: 'task_message', from: 'Origem', text: 'faça X' }])
    }
    const crlf = applyEvent([], evt(`[Task from Origem]: faça X${TASK_CONTRACT.replace(/\n/g, '\r\n')}`) as never)
    expect(crlf).toMatchObject([{ kind: 'task_message', from: 'Origem', text: 'faça X' }])
  })

  it('a turnKey do desfazer casa com o texto gravado no servidor (com o contrato)', () => {
    const stored = `[Task from Origem]: faça X${TASK_CONTRACT}`
    const items = applyEvent([], evt(stored) as never)
    const turn = {
      id: 1, localId: 'L', projectId: 1, engine: 'claude', origin: 'operator', key: turnKey(stored),
      midTurn: false, state: 'ok', limited: false, endKind: 'result', summary: null, lastRun: null,
      startedAt: '2026-11-21T00:00:00Z', endedAt: '2026-11-21T00:01:00Z',
    } as TurnDto
    expect(attachTurns(items, [turn])[0].itemIndex).toBe(0)
  })

  it('mantém intacto um texto com --- no meio (ou contrato alterado)', () => {
    const body = 'parte 1\n---\nparte 2'
    expect(applyEvent([], evt(`[Task from Origem]: ${body}`) as never))
      .toEqual([{ kind: 'task_message', from: 'Origem', text: body }])
    const altered = `faça X${TASK_CONTRACT.replace('three', 'two')}`
    expect(applyEvent([], evt(`[Task from Origem]: ${altered}`) as never))
      .toEqual([{ kind: 'task_message', from: 'Origem', text: altered.trim() }])
  })

  it('preserva o corpo markdown multilinha intacto', () => {
    const body = '**negrito**\n\n```js\nconst a = 1\n```\n- item'
    const items = applyEvent([], evt(`[Task from Origem]: ${body}`) as never)
    expect(items).toEqual([{ kind: 'task_message', from: 'Origem', text: body }])
  })

  it('ignora system-reminder anexado pelo harness', () => {
    const items = applyEvent([], evt('[Task from X]: faça algo<system-reminder>ruído</system-reminder>') as never)
    expect(items).toEqual([{ kind: 'task_message', from: 'X', text: 'faça algo' }])
  })

  it('mensagem normal do usuário NÃO vira task', () => {
    const items = applyEvent([], evt('olha essa [Task from algo]: no meio da frase') as never)
    expect(items).toEqual([{ kind: 'user_text', text: 'olha essa [Task from algo]: no meio da frase' }])
  })
})

describe('mensagem de retomada do Claudinei ([Claudinei: resume after restart])', () => {
  const evt = (text: string) => ({ kind: 'user', message: { role: 'user', content: text }, raw: { type: 'user' } })
  const BODY = 'The Claudinei service restarted in the middle of your turn. Continue where you left off; check the current state of the files before redoing anything.'

  it('prefixo do Claudinei vira claudinei_message', () => {
    const items = applyEvent([], evt(`[Claudinei: resume after restart]: ${BODY}`) as never)
    expect(items).toEqual([{ kind: 'claudinei_message', reason: 'restart', text: BODY }])
  })

  it('ignora system-reminder anexado pelo harness', () => {
    const items = applyEvent([], evt(`[Claudinei: resume after restart]: ${BODY}<system-reminder>ruído</system-reminder>`) as never)
    expect(items).toEqual([{ kind: 'claudinei_message', reason: 'restart', text: BODY }])
  })

  it('o mesmo texto no meio da frase segue user_text', () => {
    const text = 'olha isto: [Claudinei: resume after restart]: no meio da frase'
    const items = applyEvent([], evt(text) as never)
    expect(items).toEqual([{ kind: 'user_text', text }])
  })
})

describe('mensagem de retomada do limite ([Claudinei: resume after usage limit])', () => {
  const BODY = 'The usage limit window reopened. Continue where you left off; check the current state of the files before redoing anything.'
  const RESTART_BODY = 'The Claudinei service restarted in the middle of your turn. Continue where you left off; check the current state of the files before redoing anything.'
  // Transcript: `content` em string. Eco ao vivo: `content` em lista de blocos.
  const formatos = [
    ['content em string', (text: string) => ({ kind: 'user', message: { role: 'user', content: text }, raw: { type: 'user' } })],
    ['content em lista (eco ao vivo)', (text: string) => ({ kind: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, raw: {} })],
  ] as const

  it.each(formatos)('prefixo do limite vira claudinei_message reason limit; o do reinício reason restart (%s)', (_nome, evt) => {
    expect(applyEvent([], evt(`[Claudinei: resume after usage limit]: ${BODY}`) as never))
      .toEqual([{ kind: 'claudinei_message', reason: 'limit', text: BODY }])
    expect(applyEvent([], evt(`[Claudinei: resume after restart]: ${RESTART_BODY}`) as never))
      .toEqual([{ kind: 'claudinei_message', reason: 'restart', text: RESTART_BODY }])
  })

  it('ignora system-reminder anexado pelo harness', () => {
    const [, evt] = formatos[0]
    expect(applyEvent([], evt(`[Claudinei: resume after usage limit]: ${BODY}<system-reminder>ruído</system-reminder>`) as never))
      .toEqual([{ kind: 'claudinei_message', reason: 'limit', text: BODY }])
  })

  it('o mesmo texto no meio da frase segue user_text', () => {
    const [, evt] = formatos[0]
    const text = 'veja: [Claudinei: resume after usage limit]: no meio da frase'
    expect(applyEvent([], evt(text) as never)).toEqual([{ kind: 'user_text', text }])
  })
})

describe('selos do aviso de tarefa e do goal ([Claudinei: task result] / goal / goal start)', () => {
  // Transcript: `content` em string. Eco ao vivo: `content` em lista de blocos.
  const formatos = [
    ['content em string', (text: string) => ({ kind: 'user', message: { role: 'user', content: text }, raw: { type: 'user' } })],
    ['content em lista (eco ao vivo)', (text: string) => ({ kind: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, raw: {} })],
  ] as const
  const [, comoTexto] = formatos[0]

  // Cópias literais de server/src/delegate/texts.ts e server/src/goal/texts.ts.
  const UMA = '[Claudinei: task result]: Task #7 sent to Vaexa - Backend completed.\nTudo **pronto**.\n\nDetalhe na linha 2.'
  const VARIAS = '[Claudinei: task result]: Task #7 sent to Vaexa - Backend completed.\nFeito.\n\nTask #9 sent to NFE failed.\nQuebrou no build.\n(full text: list_tasks #9)\n\nTask #12 sent to Portaria completed.'
  const GOAL = '[Claudinei: goal]: Continue toward the goal: os testes passam. Turn 3/20. When it is fully met, call goal_done with the evidence.'
  const GOAL_START = '[Claudinei: goal start]: New goal: os testes passam. Work toward it turn after turn. Only when it is entirely met, call goal_done with the evidence.'
  // `copyNoticeText` de server/src/delegate/texts.ts: o selo vem sem dois-pontos.
  const COPIA = '[Claudinei: question answered by a copy] Vaexa asked: "qual a porta?". A copy of your conversation answered: "A porta é **8080**.". If this is wrong or out of date given what you are doing now, send the correction to Vaexa with dispatch_task.'

  it('selo de resultado vira claudinei_message task_result; no meio da frase segue user_text', () => {
    expect(applyEvent([], comoTexto(UMA) as never)).toEqual([{
      kind: 'claudinei_message', reason: 'task_result', text: UMA.slice('[Claudinei: task result]: '.length),
      tasks: [{ id: 7, project: 'Vaexa - Backend', status: 'completed', body: 'Tudo **pronto**.\n\nDetalhe na linha 2.' }],
    }])
    const meio = 'olha isto: [Claudinei: task result]: Task #7 sent to X completed.'
    expect(applyEvent([], comoTexto(meio) as never)).toEqual([{ kind: 'user_text', text: meio }])
  })

  it('várias tarefas numa mensagem: um bloco por tarefa, com o corte e o rodapé reconhecidos', () => {
    const [item] = applyEvent([], comoTexto(VARIAS) as never)
    expect(item).toMatchObject({ kind: 'claudinei_message', reason: 'task_result' })
    expect((item as { tasks: unknown[] }).tasks).toEqual([
      { id: 7, project: 'Vaexa - Backend', status: 'completed', body: 'Feito.' },
      { id: 9, project: 'NFE', status: 'failed', body: 'Quebrou no build.', truncated: true },
      { id: 12, project: 'Portaria', status: 'completed', body: '' },
    ])
  })

  it('selo do resultado ignora o system-reminder anexado pelo harness', () => {
    const [item] = applyEvent([], comoTexto(`${UMA}<system-reminder>ruído</system-reminder>`) as never)
    expect((item as { tasks: { body: string }[] }).tasks[0].body).toBe('Tudo **pronto**.\n\nDetalhe na linha 2.')
  })

  it('selos de goal e goal start viram claudinei_message com o critério e o turno', () => {
    expect(applyEvent([], comoTexto(GOAL) as never)).toEqual([{
      kind: 'claudinei_message', reason: 'goal', text: GOAL.slice('[Claudinei: goal]: '.length),
      criterion: 'os testes passam', turn: 3, max: 20,
    }])
    expect(applyEvent([], comoTexto(GOAL_START) as never)).toEqual([{
      kind: 'claudinei_message', reason: 'goal_start', text: GOAL_START.slice('[Claudinei: goal start]: '.length),
      criterion: 'os testes passam',
    }])
    const meio = 'veja: [Claudinei: goal]: Continue toward the goal: x. Turn 1/20.'
    expect(applyEvent([], comoTexto(meio) as never)).toEqual([{ kind: 'user_text', text: meio }])
  })

  it.each(formatos)('forma ao vivo (content em array de blocos) também é reconhecida (%s)', (_nome, evt) => {
    const reasons = [UMA, GOAL, GOAL_START, COPIA].map((t) => (applyEvent([], evt(t) as never)[0] as { reason?: string }).reason)
    expect(reasons).toEqual(['task_result', 'goal', 'goal_start', 'copy_answer'])
  })

  it('aviso da cópia (selo sem dois-pontos) vira claudinei_message copy_answer; no meio da frase segue user_text', () => {
    expect(applyEvent([], comoTexto(`${COPIA}<system-reminder>ruído</system-reminder>`) as never)).toEqual([{
      kind: 'claudinei_message', reason: 'copy_answer', text: COPIA.slice('[Claudinei: question answered by a copy] '.length),
    }])
    const meio = `veja: ${COPIA}`
    expect(applyEvent([], comoTexto(meio) as never)).toEqual([{ kind: 'user_text', text: meio }])
  })
})

describe('parentId — de QUAL subagente o item veio', () => {
  it('assistant de subagente carrega o parentId junto do fromSubagent', () => {
    const out = applyEvent([], assistantEvt([{ type: 'text', text: 'oi' }], { parent_tool_use_id: 'toolu_A' }))
    expect(out).toEqual([{ kind: 'assistant_text', text: 'oi', fromSubagent: true, parentId: 'toolu_A' }])
  })

  it('tool_call de subagente carrega o parentId', () => {
    const out = applyEvent([], assistantEvt(
      [{ type: 'tool_use', id: 'x1', name: 'Read', input: {} }],
      { parent_tool_use_id: 'toolu_B' },
    ))
    expect(out[0]).toMatchObject({ kind: 'tool_call', fromSubagent: true, parentId: 'toolu_B' })
  })

  it('item do agente principal não ganha parentId', () => {
    const out = applyEvent([], assistantEvt([{ type: 'text', text: 'oi' }]))
    expect((out[0] as { parentId?: string }).parentId).toBeUndefined()
  })
})

describe('resumo de compactação', () => {
  const userEvt = (text: string, raw: object = {}): ClaudeEvent =>
    ({ kind: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, raw }) as ClaudeEvent
  const PREAMBULO = 'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.\n\nSummary:\n1. Primary Request and Intent: …'

  it('isCompactSummary no raw marca o item como resumo de compactação (e da engine)', () => {
    const out = applyEvent([], userEvt(PREAMBULO, { isCompactSummary: true }))
    expect(out).toEqual([{ kind: 'user_text', text: PREAMBULO, fromEngine: true, compactSummary: true }])
  })

  it('sem a flag, o preâmbulo fixo do CLI basta para reconhecer o resumo', () => {
    const out = applyEvent([], userEvt(PREAMBULO))
    expect(out).toEqual([{ kind: 'user_text', text: PREAMBULO, fromEngine: true, compactSummary: true }])
  })

  it('texto comum do usuário não vira resumo', () => {
    expect(applyEvent([], userEvt('faça X'))).toEqual([{ kind: 'user_text', text: 'faça X' }])
  })
})

/**
 * A fronteira de compactação (system/compact_boundary) chega ANTES do resumo e é
 * a única que sabe o tamanho do contexto de antes. Ela vira um item provisório
 * que o resumo seguinte absorve — assim a linha "Contexto compactado" pode dizer
 * de quantos tokens veio. Ao vivo o campo é compact_metadata.pre_tokens; no
 * transcript, compactMetadata.preTokens (medido no CLI 2.1.261).
 */
describe('fronteira de compactação alimenta o resumo', () => {
  const userEvt = (text: string, raw: object = {}): ClaudeEvent =>
    ({ kind: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, raw }) as ClaudeEvent
  const boundary = (raw: object): ClaudeEvent => ({ kind: 'system', subtype: 'compact_boundary', raw }) as ClaudeEvent
  const PREAMBULO = 'This session is being continued from a previous conversation that ran out of context.\n\nSummary:\n1. …'

  it('ao vivo: compact_metadata.pre_tokens vira preTokens do resumo seguinte', () => {
    const afterBoundary = applyEvent([], boundary({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 143838, post_tokens: 6313 } }))
    expect(afterBoundary).toEqual([{ kind: 'compact_boundary', preTokens: 143838 }])
    const out = applyEvent(afterBoundary, userEvt(PREAMBULO, { isCompactSummary: true }))
    expect(out).toEqual([{ kind: 'user_text', text: PREAMBULO, fromEngine: true, compactSummary: true, preTokens: 143838 }])
  })

  it('no transcript: compactMetadata.preTokens', () => {
    const out = applyEvent([], boundary({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto', preTokens: 99000 } }))
    expect(out).toEqual([{ kind: 'compact_boundary', preTokens: 99000 }])
  })

  it('fronteira sem tamanho ainda é absorvida pelo resumo, que fica sem preTokens', () => {
    const out = applyEvent(applyEvent([], boundary({})), userEvt(PREAMBULO, { isCompactSummary: true }))
    expect(out).toEqual([{ kind: 'user_text', text: PREAMBULO, fromEngine: true, compactSummary: true }])
  })

  it('resumo sem fronteira antes segue normal, e um texto comum não absorve a fronteira', () => {
    expect(applyEvent([], userEvt(PREAMBULO, { isCompactSummary: true })))
      .toEqual([{ kind: 'user_text', text: PREAMBULO, fromEngine: true, compactSummary: true }])
    const out = applyEvent(applyEvent([], boundary({})), userEvt('faça X'))
    expect(out).toEqual([{ kind: 'compact_boundary' }, { kind: 'user_text', text: 'faça X' }])
  })

  it('outros eventos system seguem ignorados', () => {
    expect(applyEvent([], { kind: 'system', subtype: 'status', raw: { status: 'compacting' } } as ClaudeEvent)).toEqual([])
  })
})

describe('pacote de contexto da troca de motor ([Claudinei: context handoff])', () => {
  const formatos = [
    ['content em string', (text: string) => ({ kind: 'user', message: { role: 'user', content: text }, raw: { type: 'user' } })],
    ['content em lista (eco ao vivo)', (text: string) => ({ kind: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, raw: {} })],
  ] as const
  // Saída real do `buildHandoff` (server/src/branch/handoff.ts).
  const PACOTE = '[Claudinei: context handoff]: This conversation continues one held with Claude Code in this same folder. Below are its 2 most recent messages, whole, oldest first (about 13 tokens). The full conversation is at /home/u/.claude/projects/-tmp-x/abc.jsonl; read it only if you need something older. If no request follows, reply with one short line confirming you have the context.\n\n=== operator ===\noi\n\n=== agent ===\nolá, tudo certo'
  const CORPO = '=== operator ===\noi\n\n=== agent ===\nolá, tudo certo'

  it.each(formatos)('mensagem com o selo vira o cartão (%s)', (_nome, evt) => {
    expect(applyEvent([], evt(PACOTE) as never)).toEqual([{
      kind: 'claudinei_message', reason: 'handoff', engineLabel: 'Claude Code', messages: 2, tokens: 13, text: CORPO,
    }])
  })

  it('com o pedido do operador junto, o request sai separado', () => {
    const [, evt] = formatos[0]
    expect(applyEvent([], evt(`${PACOTE}\n\n=== request ===\ne agora?`) as never)).toEqual([{
      kind: 'claudinei_message', reason: 'handoff', engineLabel: 'Claude Code', messages: 2, tokens: 13, text: CORPO, request: 'e agora?',
    }])
  })

  // O corpo leva texto cru da conversa de origem: um /compact manual grava
  // `<command-name>…` como mensagem do operador; ferramentas e o agente podem
  // citar caveat e reminder. Nada disso pode tirar o pacote do cartão nem
  // cortar trechos do corpo.
  it.each([
    ['<command-name>', '=== operator ===\n<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>'],
    ['<local-command-caveat>', '=== operator ===\n<local-command-caveat>Caveat: The messages below were generated by the user while running local commands.</local-command-caveat>'],
    ['<local-command-stdout>', '=== tool ===\n<local-command-stdout>Compacted</local-command-stdout>'],
    ['<system-reminder> citado', '=== agent ===\nveja o que veio: <system-reminder>lembrete citado</system-reminder> no fim'],
    ['<task-notification>', '=== agent ===\n<task-notification><summary>x</summary></task-notification>'],
  ])('corpo citando %s segue o cartão, com o corpo intacto', (_nome, trecho) => {
    const [, evt] = formatos[0]
    const corpo = `${CORPO}\n\n${trecho}`
    expect(applyEvent([], evt(`${PACOTE}\n\n${trecho}\n\n=== request ===\ne agora?`) as never)).toEqual([{
      kind: 'claudinei_message', reason: 'handoff', engineLabel: 'Claude Code', messages: 2, tokens: 13, text: corpo, request: 'e agora?',
    }])
  })

  it('o reminder que o harness anexa no fim sai; o citado no corpo fica', () => {
    const [, evt] = formatos[0]
    const citado = '=== agent ===\n<system-reminder>citado</system-reminder> no meio'
    expect(applyEvent([], evt(`${PACOTE}\n\n${citado}\n\n=== request ===\ne agora?\n<system-reminder>do harness</system-reminder>`) as never)).toEqual([{
      kind: 'claudinei_message', reason: 'handoff', engineLabel: 'Claude Code', messages: 2, tokens: 13, text: `${CORPO}\n\n${citado}`, request: 'e agora?',
    }])
  })

  it('sequência longa de espaços não trava (sem backtracking quadrático)', () => {
    const [, evt] = formatos[0]
    const espacos = ' '.repeat(200_000)
    const t0 = performance.now()
    const [item] = applyEvent([], evt(`${PACOTE}\n\n=== request ===\ne agora?${espacos}x`) as never)
    applyEvent([], evt(`${PACOTE}\n\n=== request ===\ne agora?${espacos}<system-reminder>r</system-reminder>${espacos}`) as never)
    expect(performance.now() - t0).toBeLessThan(100)
    expect(item).toMatchObject({ kind: 'claudinei_message', reason: 'handoff', request: `e agora?${espacos}x` })
  })

  it('vários reminders do harness no fim saem todos', () => {
    const [, evt] = formatos[0]
    const fim = '\n<system-reminder>um</system-reminder>\n\n  <system-reminder>dois</system-reminder>  \n'
    expect(applyEvent([], evt(`${PACOTE}\n\n=== request ===\ne agora?${fim}`) as never)).toEqual([{
      kind: 'claudinei_message', reason: 'handoff', engineLabel: 'Claude Code', messages: 2, tokens: 13, text: CORPO, request: 'e agora?',
    }])
  })

  // O servidor grava a chave do texto que mandou (o pacote inteiro, com o
  // cabeçalho); o cartão guarda só o corpo, então leva a chave pronta.
  it.each(formatos)('o cartão leva a turnKey do texto cru do pacote (%s)', (_nome, evt) => {
    const enviado = `${PACOTE}\n\n=== request ===\ne agora?`
    const [item] = applyEventComTurnKey([], evt(enviado) as never)
    expect(item).toMatchObject({ reason: 'handoff', turnKey: turnKey(enviado) })
    // Com a nota do desfazer na frente e o reminder do harness no fim: a mesma chave.
    const comNota = withNote(CONVERSATION_REWOUND_NOTE, enviado)
    const itens = applyEventComTurnKey([], evt(`${comNota}\n<system-reminder>do harness</system-reminder>`) as never)
    expect(itens[1]).toMatchObject({ reason: 'handoff', turnKey: turnKey(comNota) })
    expect(turnKey(comNota)).toBe(turnKey(enviado))
  })

  it('o selo no meio da frase segue user_text', () => {
    const [, evt] = formatos[0]
    const text = `veja: ${PACOTE}`
    expect(applyEvent([], evt(text) as never)).toEqual([{ kind: 'user_text', text }])
  })
})

describe('notas do desfazer na frente da mensagem ([Claudinei: files reverted] e [Claudinei: conversation rewound])', () => {
  const evt = (text: string) => ({ kind: 'user', message: { role: 'user', content: text }, raw: { type: 'user' } }) as never
  const FILES = filesRevertedNote(['src/a.ts', 'dir com espaço/b.ts'])

  it('nota files reverted vira claudinei_message files_reverted e o user_text fica sem ela', () => {
    expect(applyEvent([], evt(withNote(FILES, 'agora faça Y')))).toEqual([
      { kind: 'claudinei_message', reason: 'files_reverted', text: FILES },
      { kind: 'user_text', text: 'agora faça Y' },
    ])
  })

  it('nota conversation rewound vira claudinei_message conversation_rewound e o user_text fica sem ela', () => {
    expect(applyEvent([], evt(withNote(CONVERSATION_REWOUND_NOTE, 'texto editado')))).toEqual([
      { kind: 'claudinei_message', reason: 'conversation_rewound', text: CONVERSATION_REWOUND_NOTE },
      { kind: 'user_text', text: 'texto editado' },
    ])
  })

  it('as duas notas juntas, na ordem, e a mensagem de tarefa por baixo segue task_message', () => {
    const text = withNote(CONVERSATION_REWOUND_NOTE, withNote(FILES, '[Task from Outro]: faça Z'))
    expect(applyEvent([], evt(`${text}<system-reminder>ruído</system-reminder>`))).toEqual([
      { kind: 'claudinei_message', reason: 'conversation_rewound', text: CONVERSATION_REWOUND_NOTE },
      { kind: 'claudinei_message', reason: 'files_reverted', text: FILES },
      { kind: 'task_message', from: 'Outro', text: 'faça Z' },
    ])
  })

  // A nota vem colada na frente do texto cru, antes do selo do pacote da ⇄:
  // sai antes de qualquer teste, senão o caveat citado no corpo do pacote
  // apaga a mensagem inteira, ou o selo deixa de estar no começo.
  it('nota na frente do pacote da ⇄ cujo corpo cita <local-command-caveat>: nota + cartão com o corpo intacto', () => {
    const corpo = '=== operator ===\noi\n\n=== agent ===\n<local-command-caveat>Caveat: The messages below were generated by the user while running local commands.</local-command-caveat>'
    const pacote = '[Claudinei: context handoff]: This conversation continues one held with Claude Code in this same folder. Below are its 2 most recent messages, whole, oldest first (about 13 tokens). The full conversation is at /home/u/.claude/projects/-tmp-x/abc.jsonl; read it only if you need something older. If no request follows, reply with one short line confirming you have the context.\n\n'
      + `${corpo}\n\n=== request ===\ne agora?`
    expect(applyEvent([], evt(withNote(CONVERSATION_REWOUND_NOTE, withNote(FILES, pacote))))).toEqual([
      { kind: 'claudinei_message', reason: 'conversation_rewound', text: CONVERSATION_REWOUND_NOTE },
      { kind: 'claudinei_message', reason: 'files_reverted', text: FILES },
      { kind: 'claudinei_message', reason: 'handoff', engineLabel: 'Claude Code', messages: 2, tokens: 13, text: corpo, request: 'e agora?' },
    ])
  })

  it('nota na frente do pacote da ⇄ sem nada citado: nota + cartão', () => {
    const pacote = '[Claudinei: context handoff]: This conversation continues one held with Claude Code in this same folder. Below are its 2 most recent messages, whole, oldest first (about 13 tokens). The full conversation is at /home/u/.claude/projects/-tmp-x/abc.jsonl; read it only if you need something older. If no request follows, reply with one short line confirming you have the context.\n\n=== operator ===\noi\n\n=== agent ===\nolá'
    expect(applyEvent([], evt(withNote(FILES, pacote)))).toEqual([
      { kind: 'claudinei_message', reason: 'files_reverted', text: FILES },
      { kind: 'claudinei_message', reason: 'handoff', engineLabel: 'Claude Code', messages: 2, tokens: 13, text: '=== operator ===\noi\n\n=== agent ===\nolá' },
    ])
  })

  it('o prefixo no meio da frase segue user_text', () => {
    const text = `olha: ${CONVERSATION_REWOUND_NOTE}\n\nnada`
    expect(applyEvent([], evt(text))).toEqual([{ kind: 'user_text', text }])
  })
})
