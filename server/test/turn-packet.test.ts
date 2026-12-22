import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AgentEvent, Engine } from '../src/engine/types.js'
import { getEngine } from '../src/engine/index.js'
import { transcriptPath } from '../src/history.js'
import {
  buildTurnPacket, PACKET_MAX_CHARS, PACKET_TOOL_RESULT_MAX, readTurnPacket,
} from '../src/delegate/turn-packet.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const CLAUDE_FIX = join(__dirname, 'fixtures', 'branch', 'claude-transcript.jsonl')
const CLAUDE_ID = '11111111-1111-4111-8111-111111111111'
const HEAD = '=== the turn in progress (not finished yet) ==='

const userText = (text: string, raw: object = {}): AgentEvent =>
  ({ kind: 'user', message: { role: 'user', content: text }, raw }) as AgentEvent
/** Entrou com o turno já andando (o `queued_command` do transcript do Claude). */
const meio = (text: string): AgentEvent => ({ ...userText(text), midTurn: true }) as AgentEvent
const say = (text: string, raw: object = {}): AgentEvent =>
  ({ kind: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, raw }) as AgentEvent
const tool = (id: string, name: string, input: unknown, raw: object = {}): AgentEvent =>
  ({ kind: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }, raw }) as AgentEvent
const toolResult = (id: string, content: unknown, raw: object = {}): AgentEvent =>
  ({ kind: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] }, raw }) as AgentEvent

describe('pacote do turno em andamento', () => {
  it('as linhas na ordem: cabeçalho, a mensagem que abriu, as ferramentas e o último texto', () => {
    const packet = buildTurnPacket([
      userText('[Task from Outro] faça a coisa'),
      say('vou olhar'),
      tool('t1', 'Bash', { command: 'ls -la' }),
      toolResult('t1', 'total 0'),
      tool('t2', 'Read', { file_path: '/a/b.ts' }),
      toolResult('t2', [{ type: 'text', text: 'conteúdo\ndo arquivo' }]),
      say('lendo os arquivos'),
      tool('t3', 'Grep', { pattern: 'x' }),
    ])
    expect(packet).toBe([
      HEAD,
      'Started with: [Task from Outro] faça a coisa',
      'Tool: Bash ls -la → total 0',
      'Tool: Read /a/b.ts → conteúdo do arquivo',
      'Tool: Grep x → (no result yet)',
      'Last text from the assistant: lendo os arquivos',
    ].join('\n'))
  })

  it('o resultado de cada ferramenta sai cortado em 400 caracteres', () => {
    const packet = buildTurnPacket([
      userText('começa'),
      tool('t1', 'Bash', { command: 'cat grande' }),
      toolResult('t1', 'y'.repeat(1000)),
    ])!
    const linha = packet.split('\n').find((l) => l.startsWith('Tool: '))!
    expect(linha).toBe(`Tool: Bash cat grande → ${'y'.repeat(PACKET_TOOL_RESULT_MAX)}…`)
    expect(packet).toContain('Last text from the assistant: (none yet)')
  })

  it('acima do teto, saem as ferramentas mais antigas; a abertura e o último texto ficam', () => {
    const events: AgentEvent[] = [userText('a abertura do turno')]
    for (let i = 0; i < 100; i++) {
      events.push(tool(`t${i}`, 'Bash', { command: `passo-${i}` }), toolResult(`t${i}`, 'r'.repeat(500)))
    }
    events.push(say('o último texto'))
    const packet = buildTurnPacket(events)!
    expect(packet.length).toBeLessThanOrEqual(PACKET_MAX_CHARS)
    const linhas = packet.split('\n')
    expect(linhas[0]).toBe(HEAD)
    expect(linhas[1]).toBe('Started with: a abertura do turno')
    expect(linhas.at(-1)).toBe('Last text from the assistant: o último texto')
    expect(packet).toContain('Tool: Bash passo-99 →')
    expect(packet).not.toContain('Tool: Bash passo-0 →')
    // Saem das mais antigas: as que ficam são um bloco contínuo até a última.
    const ficaram = linhas.filter((l) => l.startsWith('Tool: ')).map((l) => Number(/passo-(\d+)/.exec(l)![1]))
    expect(ficaram.length).toBeGreaterThan(10)
    expect(ficaram).toEqual(Array.from({ length: ficaram.length }, (_, i) => 100 - ficaram.length + i))
    expect(packet).toContain(`(${100 - ficaram.length} older tool calls left out)`)
  })

  it('lista vazia (ou sem nada do turno) dá null', () => {
    expect(buildTurnPacket([])).toBeNull()
    expect(buildTurnPacket([{ kind: 'system', subtype: 'x', raw: {} } as AgentEvent])).toBeNull()
  })

  it('sem a mensagem que abriu o turno, a do meio não é dada como a abertura', () => {
    expect(buildTurnPacket([meio('e o log?'), say('vendo o log')]))
      .toBe([HEAD, 'Started with: (not recorded)', 'Last text from the assistant: vendo o log'].join('\n'))
  })

  it('subagente e texto injetado pela CLI ficam de fora', () => {
    const packet = buildTurnPacket([
      userText('lembrete da CLI', { isMeta: true }),
      userText('a pergunta'),
      say('do subagente', { parent_tool_use_id: 'x' }),
      say('da principal'),
    ])
    expect(packet).toBe([HEAD, 'Started with: a pergunta', 'Last text from the assistant: da principal'].join('\n'))
  })
})

describe('readTurnPacket', () => {
  let tmp: string
  let antes: string | undefined
  beforeEach(() => {
    antes = process.env.CLAUDE_CONFIG_DIR
    tmp = mkdtempSync(join(tmpdir(), 'turn-packet-'))
    process.env.CLAUDE_CONFIG_DIR = join(tmp, 'claude')
  })
  afterEach(() => {
    if (antes === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = antes
    rmSync(tmp, { recursive: true, force: true })
  })

  it('lê o transcript e fica com os eventos desde o início do turno', async () => {
    const projectPath = join(tmp, 'projeto')
    const destino = transcriptPath(join(tmp, 'claude'), projectPath, CLAUDE_ID)
    mkdirSync(dirname(destino), { recursive: true })
    copyFileSync(CLAUDE_FIX, destino)
    const claude = getEngine('claude')
    const packet = await readTurnPacket(claude, projectPath, CLAUDE_ID, Date.parse('2026-11-20T10:05:00.000Z'))
    expect(packet).toBe([HEAD, 'Started with: segunda pergunta', 'Last text from the assistant: segunda resposta'].join('\n'))
    // Nada escrito depois do início: null.
    expect(await readTurnPacket(claude, projectPath, CLAUDE_ID, Date.parse('2026-11-20T11:00:00.000Z'))).toBeNull()
  })

  it('motor sem hora nos eventos: o turno é o que vem desde a última mensagem que o abriu', async () => {
    const fake = {
      readHistory: async () => [userText('antiga'), say('resposta antiga'), userText('a de agora'), say('trabalhando')],
    } as unknown as Engine
    const packet = await readTurnPacket(fake, '/x', 'id', Date.now())
    expect(packet).toBe([HEAD, 'Started with: a de agora', 'Last text from the assistant: trabalhando'].join('\n'))
  })

  it('sem hora nos eventos, a mensagem que entrou no meio do turno não é a que o abriu', async () => {
    const eventos = [userText('antiga'), say('velha'), userText('a de agora'), say('trabalhando'), meio('e o log?'), say('vendo o log')]
    const esperado = [HEAD, 'Started with: a de agora', 'Last text from the assistant: vendo o log'].join('\n')
    expect(await readTurnPacket({ readHistory: async () => eventos } as unknown as Engine, '/x', 'id', Date.now())).toBe(esperado)
    // Em páginas: a que só tem a do meio ainda não chegou ao começo do turno.
    const emPaginas = {
      readHistoryPage: async (_p: string, _id: string, o: { before?: number }) => {
        const fim = o.before ?? eventos.length
        const ini = Math.max(0, fim - 2)
        return { events: eventos.slice(ini, fim).map((e, i) => ({ ...e, pos: ini + i })), start: ini, atStart: ini === 0 }
      },
    } as unknown as Engine
    expect(await readTurnPacket(emPaginas, '/x', 'id', Date.now())).toBe(esperado)
  })

  it('a hora da mensagem do meio do turno é a de quando entrou na fila: anterior ao turno, não o corta', async () => {
    const t0 = Date.parse('2026-11-20T10:00:00.000Z')
    const em = (evt: AgentEvent, ms: number) => ({ ...evt, at: t0 + ms }) as AgentEvent
    const eventos = [
      em(userText('antiga'), 0), em(say('velha'), 100), em(userText('nova'), 5000),
      em(tool('t1', 'bash', { command: 'ls' }), 5100), em(toolResult('t1', 'ok'), 5200),
      em(meio('<task-notification>\n<summary>acabou</summary>\n</task-notification>'), 3000), em(meio('e o log?'), 5150), em(say('agora'), 5300),
    ]
    expect(await readTurnPacket({ readHistory: async () => eventos } as unknown as Engine, '/x', 'id', t0 + 4000))
      .toBe([HEAD, 'Started with: nova', 'Tool: bash ls → ok', 'Last text from the assistant: agora'].join('\n'))
  })

  it('hora em milissegundos no raw (o OpenCode): também filtra', async () => {
    const t0 = Date.parse('2026-11-20T10:00:00.000Z')
    const fake = {
      readHistory: async () => [
        userText('antiga', { time: { start: t0 } }), say('velha', { time: { start: t0 + 100 } }),
        userText('nova', { time: { start: t0 + 5000 } }), say('agora', { time: { start: t0 + 5100 } }),
      ],
    } as unknown as Engine
    expect(await readTurnPacket(fake, '/x', 'id', t0 + 4000))
      .toBe([HEAD, 'Started with: nova', 'Last text from the assistant: agora'].join('\n'))
  })

  it('`time` numérico na linha (o Kimi): também filtra pela hora, não pela última mensagem do operador', async () => {
    const t0 = Date.parse('2026-11-20T10:00:00.000Z')
    const fake = {
      readHistory: async () => [
        userText('antiga', { time: t0 }), say('velha', { time: t0 + 100 }),
        userText('nova', { time: t0 + 5000 }), say('agora', { time: t0 + 5100 }),
      ],
    } as unknown as Engine
    expect(await readTurnPacket(fake, '/x', 'id', t0 + 4000))
      .toBe([HEAD, 'Started with: nova', 'Last text from the assistant: agora'].join('\n'))
    // O turno ainda não escreveu nada: null, em vez do turno anterior.
    expect(await readTurnPacket(fake, '/x', 'id', t0 + 9000)).toBeNull()
  })

  it('o `at` do evento vale mais que o `raw` (a mensagem do OpenCode guarda a hora fora da parte)', async () => {
    const t0 = Date.parse('2026-11-20T10:00:00.000Z')
    const eventos = [{ ...userText('antiga'), at: t0 }, { ...say('velha'), at: t0 + 100 }] as AgentEvent[]
    const fake = { readHistory: async () => eventos } as unknown as Engine
    expect(await readTurnPacket(fake, '/x', 'id', t0 + 4000)).toBeNull()
  })

  it('a parte do operador sem hora entre turnos com hora (OpenCode): entra no turno novo', async () => {
    const t0 = Date.parse('2026-11-20T10:00:00.000Z')
    const eventos = [
      userText('antiga'), say('velha', { time: { start: t0 + 100 } }),
      userText('[Task from Outro] nova'),
      tool('t1', 'bash', { command: 'ls' }, { state: { time: { start: t0 + 5000 } } }),
      toolResult('t1', 'ok', { state: { time: { start: t0 + 5000 } } }),
      say('agora', { time: { start: t0 + 5100 } }),
    ]
    const fake = { readHistory: async () => eventos } as unknown as Engine
    expect(await readTurnPacket(fake, '/x', 'id', t0 + 4000)).toBe([
      HEAD, 'Started with: [Task from Outro] nova', 'Tool: bash ls → ok', 'Last text from the assistant: agora',
    ].join('\n'))
    // Só a mensagem do operador escrita até agora: já há pacote.
    const soAbertura = { readHistory: async () => eventos.slice(0, 3) } as unknown as Engine
    expect(await readTurnPacket(soAbertura, '/x', 'id', t0 + 4000))
      .toBe([HEAD, 'Started with: [Task from Outro] nova', 'Last text from the assistant: (none yet)'].join('\n'))
  })
})
