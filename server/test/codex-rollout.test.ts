import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { sessionsRoot, findRollout, parseRollout, latestThreadForCwd } from '../src/engine/codex/rollout.js'

/** Cria `<root>/YYYY/MM/DD/rollout-<stamp>-<threadId>.jsonl` com as linhas dadas (uma por objeto). */
function writeRollout(root: string, threadId: string, dateParts: [string, string, string], lines: unknown[]) {
  const [y, m, d] = dateParts
  const dir = join(root, y, m, d)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `rollout-${y}-${m}-${d}T00-00-00-${threadId}.jsonl`)
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  return file
}

function sessionMeta(id: string, cwd: string) {
  return { type: 'session_meta', payload: { id, cwd, timestamp: '2026-01-01T00:00:00.000Z', originator: 'codex-tui' } }
}

function userMessage(text: string) {
  return { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }
}

function assistantMessage(text: string) {
  return { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } }
}

function reasoning(summaryText: string) {
  return { type: 'response_item', payload: { type: 'reasoning', summary: [{ type: 'summary_text', text: summaryText }], content: null } }
}

function functionCall() {
  return { type: 'response_item', payload: { type: 'function_call', name: 'exec_command', arguments: '{"cmd":"ls"}', call_id: 'call_1' } }
}

describe('sessionsRoot', () => {
  const originalCodexHome = process.env.CODEX_HOME

  afterEach(() => {
    if (originalCodexHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = originalCodexHome
  })

  it('respeita CODEX_HOME quando setado', () => {
    process.env.CODEX_HOME = '/tmp/fake-codex-home'
    expect(sessionsRoot()).toBe(join('/tmp/fake-codex-home', 'sessions'))
  })

  it('cai no default ~/.codex/sessions quando CODEX_HOME não está setado', () => {
    delete process.env.CODEX_HOME
    expect(sessionsRoot().endsWith(join('.codex', 'sessions'))).toBe(true)
  })
})

describe('findRollout / parseRollout / latestThreadForCwd', () => {
  let root: string

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true })
  })

  it('findRollout acha o arquivo na árvore YYYY/MM/DD pelo threadId', () => {
    root = mkdtempSync(join(tmpdir(), 'codex-sessions-'))
    const threadId = '019e5960-d46b-7ba0-9678-fcca7b2bcae1'
    const file = writeRollout(root, threadId, ['2026', '05', '24'], [sessionMeta(threadId, '/tmp/proj')])

    expect(findRollout(root, threadId)).toBe(file)
  })

  it('findRollout devolve null quando o threadId não existe', () => {
    root = mkdtempSync(join(tmpdir(), 'codex-sessions-'))
    writeRollout(root, 'other-thread', ['2026', '05', '24'], [sessionMeta('other-thread', '/tmp/proj')])

    expect(findRollout(root, 'nao-existe')).toBeNull()
  })

  it('findRollout devolve null quando o diretório root não existe', () => {
    expect(findRollout(join(tmpdir(), 'codex-sessions-inexistente'), 'qualquer')).toBeNull()
  })

  it('parseRollout normaliza message (user/assistant) e reasoning em AgentEvent', async () => {
    root = mkdtempSync(join(tmpdir(), 'codex-sessions-'))
    const threadId = 'thread-parse'
    const file = writeRollout(root, threadId, ['2026', '01', '01'], [
      sessionMeta(threadId, '/tmp/proj'),
      userMessage('oi codex'),
      reasoning('pensando...'),
      assistantMessage('PONG'),
    ])

    const events = await parseRollout(file)
    expect(events).toHaveLength(3)

    expect(events[0].kind).toBe('user')
    expect((events[0] as any).message).toMatchObject({ role: 'user', content: [{ type: 'text', text: 'oi codex' }] })

    expect(events[1].kind).toBe('assistant')
    expect((events[1] as any).message).toMatchObject({ role: 'assistant', content: [{ type: 'thinking', thinking: 'pensando...' }] })

    expect(events[2].kind).toBe('assistant')
    expect((events[2] as any).message).toMatchObject({ role: 'assistant', content: [{ type: 'text', text: 'PONG' }] })
  })

  it('parseRollout ignora function_call e não lança em linha corrompida', async () => {
    root = mkdtempSync(join(tmpdir(), 'codex-sessions-'))
    const threadId = 'thread-garbage'
    const dir = join(root, '2026', '01', '02')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `rollout-2026-01-02T00-00-00-${threadId}.jsonl`)
    const raw = [
      JSON.stringify(sessionMeta(threadId, '/tmp/proj')),
      JSON.stringify(functionCall()),
      '{isso nao e json valido',
      JSON.stringify(assistantMessage('depois do lixo')),
    ].join('\n') + '\n'
    writeFileSync(file, raw)

    const events = await parseRollout(file)
    expect(events).toHaveLength(1)
    expect(events[0].kind).toBe('assistant')
    expect((events[0] as any).message.content[0]).toMatchObject({ type: 'text', text: 'depois do lixo' })
  })

  it('identifica instruções developer/system como conteúdo da engine, preservando autoria e texto originais', async () => {
    root = mkdtempSync(join(tmpdir(), 'codex-sessions-'))
    const text = '<skills_instructions>\n## Skills\n- **imagegen**: gera imagens\n</skills_instructions>'
    const injected = ['developer', 'system'].map((role) => ({
      type: 'response_item', payload: { type: 'message', role, content: [{ type: 'input_text', text }] },
    }))
    const file = writeRollout(root, 'skills', ['2026', '09', '06'], [
      ...injected, userMessage(text), assistantMessage('Vou usar a skill.'),
    ])

    const events = await parseRollout(file)
    expect(events).toHaveLength(4)
    for (const [i, raw] of injected.entries()) {
      expect(events[i]).toEqual({
        kind: 'user', fromEngine: true,
        message: { role: raw.payload.role, content: [{ type: 'text', text }] }, raw,
      })
    }
    // Copiar o mesmo XML como pedido não transforma uma mensagem real em evento.
    expect(events[2]).toMatchObject({ kind: 'user', message: { role: 'user' } })
    expect(events[2]).not.toHaveProperty('fromEngine')
    expect(events[3]).toMatchObject({ kind: 'assistant', message: { role: 'assistant' } })
    expect(events[3]).not.toHaveProperty('fromEngine')
  })

  it('parseRollout devolve [] quando o arquivo não existe', async () => {
    await expect(parseRollout(join(tmpdir(), 'nao-existe-de-jeito-nenhum.jsonl'))).resolves.toEqual([])
  })

  it('usa a origem dos content items para plugins/ambiente com role:user, sem classificar pelo XML', async () => {
    root = mkdtempSync(join(tmpdir(), 'codex-sessions-'))
    const text = '<recommended_plugins>\n- GitHub\n</recommended_plugins><environment_context>\n<cwd>/projeto</cwd>\n</environment_context>'
    const withKinds = (kinds: unknown) => ({ ...userMessage(text), payload: {
      ...userMessage(text).payload, internal_chat_message_metadata_passthrough: { content_item_kinds: kinds },
    } })
    const file = writeRollout(root, 'plugins', ['2026', '09', '06'], [
      withKinds(['plugins.recommendations', 'environments.environment_context']),
      withKinds(['user.text']), withKinds(['plugins.recommendations', 'user.text']),
      withKinds([]), withKinds('plugins.recommendations'), withKinds(['unknown.context']), userMessage(text),
    ])
    const events = await parseRollout(file)
    expect(events[0]).toMatchObject({ kind: 'user', fromEngine: true, message: { role: 'user', content: [{ type: 'text', text }] } })
    for (const event of events.slice(1)) expect(event).not.toHaveProperty('fromEngine')
  })

  it('lê metadados extensos do Codex e não retoma o subagente da mesma pasta', () => {
    root = mkdtempSync(join(tmpdir(), 'codex-sessions-'))
    const date: [string, string, string] = ['2026', '12', '25']
    const meta = sessionMeta('principal', '/tmp/cópia')
    const parent = writeRollout(root, 'principal', date, [{ ...meta, payload: { instructions: 'ã'.repeat(12000), ...meta.payload } }])
    utimesSync(parent, 1, 1)
    writeRollout(root, 'sub', date, [{ ...meta, payload: { ...meta.payload, id: 'sub', source: { subagent: {} } } }])
    expect(latestThreadForCwd(root, '/tmp/cópia')).toBe('principal')
  })

  it('latestThreadForCwd devolve o thread_id do rollout cujo cwd bate', () => {
    root = mkdtempSync(join(tmpdir(), 'codex-sessions-'))
    writeRollout(root, 'thread-a', ['2026', '01', '01'], [sessionMeta('thread-a', '/tmp/alfa')])
    writeRollout(root, 'thread-b', ['2026', '01', '02'], [sessionMeta('thread-b', '/tmp/beta')])

    expect(latestThreadForCwd(root, '/tmp/beta')).toBe('thread-b')
    expect(latestThreadForCwd(root, '/tmp/alfa')).toBe('thread-a')
  })

  it('latestThreadForCwd pula os threads excluídos (conversa do terminal vizinho)', () => {
    root = mkdtempSync(join(tmpdir(), 'codex-sessions-'))
    const meu = writeRollout(root, 'thread-meu', ['2026', '01', '01'], [sessionMeta('thread-meu', '/tmp/juntos')])
    const alheio = writeRollout(root, 'thread-alheio', ['2026', '01', '02'], [sessionMeta('thread-alheio', '/tmp/juntos')])
    // A varredura ordena por mtime, não pela data do nome — fixar os dois é o que
    // torna o caso determinístico.
    utimesSync(meu, new Date(1000000), new Date(1000000))
    utimesSync(alheio, new Date(2000000), new Date(2000000))

    expect(latestThreadForCwd(root, '/tmp/juntos')).toBe('thread-alheio')
    expect(latestThreadForCwd(root, '/tmp/juntos', new Set(['thread-alheio']))).toBe('thread-meu')
    expect(latestThreadForCwd(root, '/tmp/juntos', new Set(['thread-alheio', 'thread-meu']))).toBeNull()
  })

  it('latestThreadForCwd devolve null quando nenhum cwd bate ou o dir não existe', () => {
    root = mkdtempSync(join(tmpdir(), 'codex-sessions-'))
    writeRollout(root, 'thread-a', ['2026', '01', '01'], [sessionMeta('thread-a', '/tmp/alfa')])

    expect(latestThreadForCwd(root, '/tmp/gama')).toBeNull()
    expect(latestThreadForCwd(join(tmpdir(), 'codex-sessions-inexistente'), '/tmp/alfa')).toBeNull()
  })
})

describe('compactação no histórico', () => {
  it('retém a fronteira com a medição anterior ao F5, sem reinjetar o resumo como fala do usuário', async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-compact-'))
    try {
      const file = writeRollout(root, 'compact', ['2026', '09', '06'], [
        sessionMeta('compact', '/tmp'),
        userMessage('oi'),
        { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: 120000 } } } },
        { type: 'compacted', payload: { message: 'internal summary', replacement_history: [] } },
        assistantMessage('depois'),
      ])
      const events = await parseRollout(file)
      expect(events).toHaveLength(3)
      expect(events[1]).toEqual({ kind: 'system', subtype: 'compact_boundary', raw: { compact_metadata: { pre_tokens: 120000 } } })
      expect(JSON.stringify(events)).not.toContain('internal summary')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
})

describe('hora das mensagens', () => {
  it('cada evento leva a hora da linha, inclusive a compactação; linha sem data fica sem o campo', async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-hora-'))
    try {
      const em = (seg: number, linha: object) => ({ timestamp: `2026-12-22T14:32:0${seg}.500Z`, ordinal: seg, ...linha })
      const at = (seg: number) => Date.parse(`2026-12-22T14:32:0${seg}.500Z`)
      const file = writeRollout(root, 'hora', ['2026', '12', '22'], [
        em(0, sessionMeta('hora', '/tmp')),
        em(1, userMessage('oi')),
        em(2, reasoning('pensando')),
        em(3, assistantMessage('olá')),
        em(4, { type: 'compacted', payload: { message: 'resumo' } }),
        userMessage('sem data'),
      ])
      const events = await parseRollout(file)
      expect(events.map((e) => (e as { at?: number }).at)).toEqual([at(1), at(2), at(3), at(4), undefined])
      expect(events[3]).toMatchObject({ kind: 'system', subtype: 'compact_boundary' })
      expect(events[4]).not.toHaveProperty('at')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
})
