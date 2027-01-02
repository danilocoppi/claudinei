import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { kimiHomeFor } from '../src/engine/kimi/kimi-home.js'
import { latestSessionId, sessionDirOf, readHistory, parseWire } from '../src/engine/kimi/kimi-history.js'
import { readLastTurnTokens, toolCalledSince } from './legacy/kimi-usage.js'

const PROJ = '/tmp/proj-hist'
const OTHER = '/tmp/proj-outro'
const envBackup = process.env.CLAUDINEI_KIMI_HOMES

let home: string
let indexLines: string[]

/** Monta um data root fake: índice + wire.jsonl da sessão. */
function seed(sessionId: string, workDir: string, wireLines: unknown[]): string {
  const dir = join(home, 'sessions', 'wd', sessionId)
  mkdirSync(join(dir, 'agents', 'main'), { recursive: true })
  writeFileSync(join(dir, 'agents', 'main', 'wire.jsonl'), wireLines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  indexLines.push(JSON.stringify({ sessionId, sessionDir: dir, workDir }))
  writeFileSync(join(home, 'session_index.jsonl'), indexLines.join('\n') + '\n')
  return dir
}

beforeEach(() => {
  process.env.CLAUDINEI_KIMI_HOMES = mkdtempSync(join(tmpdir(), 'kimi-homes-'))
  home = kimiHomeFor(PROJ)
  indexLines = []
  mkdirSync(home, { recursive: true })
})
afterEach(() => {
  if (envBackup === undefined) delete process.env.CLAUDINEI_KIMI_HOMES
  else process.env.CLAUDINEI_KIMI_HOMES = envBackup
})

describe('índice de sessões', () => {
  it('latestSessionId devolve a última conversa DESTA pasta', () => {
    seed('session_1', PROJ, [])
    seed('session_2', OTHER, [])
    seed('session_3', PROJ, [])
    expect(latestSessionId(PROJ)).toBe('session_3')
  })

  it('latestSessionId pula as sessões excluídas', () => {
    seed('session_1', PROJ, [])
    seed('session_2', PROJ, [])
    expect(latestSessionId(PROJ)).toBe('session_2')
    expect(latestSessionId(PROJ, new Set(['session_2']))).toBe('session_1')
    expect(latestSessionId(PROJ, new Set(['session_1', 'session_2']))).toBeNull()
  })

  it('sem índice (ou sem sessão da pasta) → null', () => {
    expect(latestSessionId(PROJ)).toBeNull()
    seed('session_x', OTHER, [])
    expect(latestSessionId(PROJ)).toBeNull()
  })

  it('linha corrompida no índice não derruba a leitura', () => {
    seed('session_ok', PROJ, [])
    writeFileSync(join(home, 'session_index.jsonl'), '{quebrado\n' + JSON.stringify({ sessionId: 'session_ok', sessionDir: '/d', workDir: PROJ }) + '\n')
    expect(latestSessionId(PROJ)).toBe('session_ok')
  })

  it('sessionDirOf resolve o diretório da sessão', () => {
    const dir = seed('session_9', PROJ, [])
    expect(sessionDirOf(PROJ, 'session_9')).toBe(dir)
    expect(sessionDirOf(PROJ, 'session_inexistente')).toBeNull()
  })
})

describe('toolCalledSince', () => {
  const call = (time: number) => ({ type: 'context.append_loop_event', event: { type: 'tool.call', toolCallId: 't', name: 'Bash', args: {} }, time })

  it('não atribui a última sessão da pasta ao processo que caiu sem id', async () => {
    const now = 1797984000123
    seed('session_a', PROJ, [call(now)])
    seed('session_b', PROJ, [call(now - 3000)])
    expect(await toolCalledSince(PROJ, 'session_a', now)).toBe(true)
    expect(await toolCalledSince(PROJ, 'session_a', now + 1)).toBe(false)
    expect(await toolCalledSince(PROJ, 'session_b', now)).toBe(false)
    expect(await toolCalledSince(PROJ, undefined, now)).toBe('unknown')
  })

  it('normaliza segundos inteiros ou fracionários e não descarta o segundo atual', async () => {
    seed('session_a', PROJ, [call(1797984000)])
    seed('session_b', PROJ, [call(1797984000.123)])
    expect(await toolCalledSince(PROJ, 'session_a', 1797984000999)).toBe(true)
    expect(await toolCalledSince(PROJ, 'session_a', 1797984001000)).toBe(false)
    expect(await toolCalledSince(PROJ, 'session_b', 1797984000123)).toBe(true)
  })

  it('sem id, sem wire, com registro truncado ou índice ilegível exige conferência', async () => {
    expect(await toolCalledSince(PROJ, undefined, 0)).toBe('unknown')
    expect(await toolCalledSince(PROJ, 'session_x', 0)).toBe('unknown')
    const dir = seed('session_x', PROJ, [call(123)])
    writeFileSync(join(dir, 'agents', 'main', 'wire.jsonl'), '{"type":')
    expect(await toolCalledSince(PROJ, 'session_x', 0)).toBe('unknown')
    rmSync(join(home, 'session_index.jsonl'))
    mkdirSync(join(home, 'session_index.jsonl'))
    expect(await toolCalledSince(PROJ, 'session_x', 0)).toBe('unknown')
  })
})

describe('readHistory (wire.jsonl)', () => {
  it('normaliza prompt do usuário, texto, thinking, tool call e resultado', async () => {
    seed('session_h', PROJ, [
      { type: 'metadata', protocol_version: '1.4' },
      { type: 'turn.prompt', input: [{ type: 'text', text: 'oi kimi' }], origin: { kind: 'user' } },
      // duplicata do prompt + system-reminder: NÃO devem aparecer no chat
      { type: 'context.append_message', message: { role: 'user', content: [{ type: 'text', text: 'oi kimi' }] } },
      { type: 'context.append_message', message: { role: 'user', content: [{ type: 'text', text: '<system-reminder>lixo</system-reminder>' }] } },
      { type: 'context.append_loop_event', event: { type: 'content.part', part: { type: 'think', think: 'pensando' } } },
      { type: 'context.append_loop_event', event: { type: 'content.part', part: { type: 'text', text: 'vou listar' } } },
      { type: 'context.append_loop_event', event: { type: 'tool.call', toolCallId: 't1', name: 'Bash', args: { command: 'ls' } } },
      { type: 'context.append_loop_event', event: { type: 'tool.result', toolCallId: 't1', result: { output: 'a.txt' } } },
      { type: 'context.append_loop_event', event: { type: 'step.end', usage: { output: 10 } } },
    ])
    const events = await readHistory(PROJ, 'session_h')
    expect(events.map((e) => e.kind)).toEqual(['user', 'assistant', 'assistant', 'assistant', 'user'])
    expect((events[0] as any).message.content[0].text).toBe('oi kimi')
    expect((events[1] as any).message.content[0]).toMatchObject({ type: 'thinking', thinking: 'pensando' })
    expect((events[3] as any).message.content[0]).toMatchObject({ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } })
    expect((events[4] as any).message.content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 't1', content: 'a.txt', is_error: false })
  })

  it('cada evento leva o `time` da linha; linha sem ele fica sem o campo', async () => {
    const t = 1786255589372
    const loop = (event: object, time?: number) => ({ type: 'context.append_loop_event', event, ...(time ? { time } : {}) })
    seed('session_hora', PROJ, [
      { type: 'turn.prompt', input: [{ type: 'text', text: 'oi' }], origin: { kind: 'user' }, time: t },
      loop({ type: 'content.part', part: { type: 'think', think: 'pensando' } }, t + 1000),
      loop({ type: 'tool.call', toolCallId: 't1', name: 'Bash', args: {} }, t + 2000),
      loop({ type: 'tool.result', toolCallId: 't1', result: { output: 'ok' } }, t + 3000),
      loop({ type: 'content.part', part: { type: 'text', text: 'feito' } }, t + 4000),
      loop({ type: 'content.part', part: { type: 'text', text: 'sem data' } }),
    ])
    const events = await readHistory(PROJ, 'session_hora')
    expect(events.map((e) => (e as { at?: number }).at)).toEqual([t, t + 1000, t + 2000, t + 3000, t + 4000, undefined])
    expect(events[5]).not.toHaveProperty('at')
  })

  it('tool.result com isError marca o bloco como erro', async () => {
    seed('session_e', PROJ, [
      { type: 'context.append_loop_event', event: { type: 'tool.result', toolCallId: 't9', result: { output: 'falhou', isError: true } } },
    ])
    const [e] = await readHistory(PROJ, 'session_e')
    expect((e as any).message.content[0].is_error).toBe(true)
  })

  it('sessão inexistente e arquivo ausente → []', async () => {
    await expect(readHistory(PROJ, 'session_nada')).resolves.toEqual([])
    await expect(parseWire('/nao/existe/wire.jsonl')).resolves.toEqual([])
  })

  it('linha corrompida no wire é pulada sem lançar', async () => {
    const dir = seed('session_c', PROJ, [])
    writeFileSync(join(dir, 'agents', 'main', 'wire.jsonl'),
      '{lixo\n' + JSON.stringify({ type: 'context.append_loop_event', event: { type: 'content.part', part: { type: 'text', text: 'ok' } } }) + '\n')
    const events = await readHistory(PROJ, 'session_c')
    expect(events).toHaveLength(1)
    expect((events[0] as any).message.content[0].text).toBe('ok')
  })
})

describe('tokens do turno (wire.jsonl)', () => {
  const stepEnd = (usage: unknown) => ({ type: 'context.append_loop_event', event: { type: 'step.end', usage } })

  it('soma os step.end do ÚLTIMO turno (o anterior não entra)', async () => {
    seed('session_tok', PROJ, [
      { type: 'turn.prompt', input: [{ type: 'text', text: 'turno 1' }], origin: { kind: 'user' } },
      stepEnd({ inputOther: 1000, output: 50, inputCacheRead: 20000, inputCacheCreation: 0 }),
      { type: 'turn.prompt', input: [{ type: 'text', text: 'turno 2' }], origin: { kind: 'user' } },
      stepEnd({ inputOther: 300, output: 20, inputCacheRead: 5000, inputCacheCreation: 100 }),
      stepEnd({ inputOther: 200, output: 30, inputCacheRead: 1000, inputCacheCreation: 0 }),
    ])
    const tk = await readLastTurnTokens(PROJ, 'session_tok')
    expect(tk).toEqual({
      input: 600,          // 300+100 + 200
      cachedInput: 6000,   // 5000 + 1000
      output: 50,          // 20 + 30
      reasoning: 0,
      total: 650,          // entrada + saída (cache lido fora, como no Codex)
    })
  })

  it('sem step.end (ou sessão inexistente) → undefined, não zero', async () => {
    seed('session_sem', PROJ, [{ type: 'turn.prompt', input: [], origin: { kind: 'user' } }])
    await expect(readLastTurnTokens(PROJ, 'session_sem')).resolves.toBeUndefined()
    await expect(readLastTurnTokens(PROJ, 'session_fantasma')).resolves.toBeUndefined()
  })
})
