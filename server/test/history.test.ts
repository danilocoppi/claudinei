import { describe, it, expect } from 'vitest'
import { encodeCwd, transcriptPath, readTranscript, latestTranscriptId, parseTranscriptLines, parseTranscriptText } from '../src/history.js'
import { classifyLine } from '../src/claude/parser.js'
import { textoDoOperador } from '../src/branch/handoff.js'
import { searchableTexts } from '../src/history-search.js'
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('encodeCwd', () => {
  it('replica o formato do Claude Code', () => {
    expect(encodeCwd('/home/coppi/Projects/Termaster')).toBe('-home-coppi-Projects-Termaster')
    expect(encodeCwd('/tmp/a_b.c')).toBe('-tmp-a-b-c')
  })
})

describe('readTranscript', () => {
  it('lê e classifica linhas do JSONL, ignorando lixo', async () => {
    const cfgDir = mkdtempSync(join(tmpdir(), 'cfg-'))
    const projPath = '/tmp/meu-proj'
    const dir = join(cfgDir, 'projects', encodeCwd(projPath))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'sid-1.jsonl'), [
      '{"type":"user","message":{"role":"user","content":[{"type":"text","text":"oi"}]}}',
      'linha corrompida não-json',
      '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"olá!"}]}}',
      '',
    ].join('\n'))
    const events = await readTranscript(cfgDir, projPath, 'sid-1')
    expect(events.map((e) => e.kind)).toEqual(['user', 'assistant'])
  })

  it('arquivo inexistente retorna []', async () => {
    await expect(readTranscript('/nao/existe', '/x', 'sid')).resolves.toEqual([])
  })
})

describe('mensagem que entrou no meio do turno (attachment queued_command)', () => {
  const AT = '2026-12-22T14:32:05.120Z'
  const anexo = (attachment: Record<string, unknown>, extra: Record<string, unknown> = {}) => JSON.stringify({
    type: 'attachment', uuid: 'u1', parentUuid: 'u0', isSidechain: false, timestamp: AT,
    attachment: { type: 'queued_command', commandMode: 'prompt', timestamp: AT, ...attachment }, ...extra,
  })
  const ler = (...linhas: string[]) => parseTranscriptText(linhas.join('\n'))

  it('vira mensagem do usuário, com a hora e a marca do meio do turno (prompt em partes ou em texto)', () => {
    const [partes, texto] = ler(anexo({ prompt: [{ type: 'text', text: 'e o log?' }] }), anexo({ prompt: 'e o log?' }))
    expect(partes).toMatchObject({ kind: 'user', midTurn: true, at: Date.parse(AT), message: { role: 'user', content: [{ type: 'text', text: 'e o log?' }] } })
    expect(texto).toMatchObject({ kind: 'user', midTurn: true, at: Date.parse(AT), message: { role: 'user', content: 'e o log?' } })
    expect([partes, texto].map(textoDoOperador)).toEqual(['e o log?', 'e o log?'])
  })

  it('o aviso de tarefa em segundo plano também entra, e não é texto do operador', () => {
    const [evt] = ler(anexo({ commandMode: 'task-notification', prompt: '<task-notification>\n<summary>acabou</summary>\n</task-notification>' }))
    expect(evt).toMatchObject({ kind: 'user', midTurn: true })
    expect(textoDoOperador(evt)).toBe('')
  })

  it('o que o CLI injetou (isMeta no anexo: recado de outra sessão) fica marcado como da engine', () => {
    const [evt] = ler(anexo({ isMeta: true, origin: { kind: 'peer' }, prompt: 'recado' }))
    expect(evt).toMatchObject({ kind: 'user', midTurn: true, raw: { isMeta: true } })
    expect(textoDoOperador(evt)).toBe('')
    expect(searchableTexts(evt, true)).toEqual([])
  })

  it('a busca acha a mensagem do meio do turno', () => {
    const [evt] = ler(anexo({ prompt: [{ type: 'text', text: 'e o log?' }] }))
    expect(searchableTexts(evt, false)).toEqual([{ field: 'text', text: 'e o log?' }])
  })

  it('outro modo, subagente, sem texto ou outro anexo: continua fora da conversa', () => {
    const eventos = ler(
      anexo({ commandMode: 'bash', prompt: 'ls' }),
      anexo({ prompt: 'oi' }, { isSidechain: true }),
      anexo({ prompt: '' }), anexo({ prompt: [] }), anexo({ prompt: { texto: 'oi' } }), anexo({}),
      JSON.stringify({ type: 'attachment', attachment: { type: 'todo_reminder', prompt: 'oi', commandMode: 'prompt' } }),
      JSON.stringify({ type: 'attachment', attachment: null }),
    )
    expect(eventos.map((e) => e.kind)).toEqual(Array(8).fill('raw'))
  })

  it('na página, leva o byte da linha', () => {
    const linha = anexo({ prompt: 'e o log?' })
    expect(parseTranscriptLines([{ text: linha, pos: 4096 }])).toMatchObject([{ kind: 'user', midTurn: true, pos: 4096 }])
  })

  it('no stream ao vivo nada muda: ali quem mostra a mensagem é quem a enviou', () => {
    expect(classifyLine(anexo({ prompt: 'e o log?' }))?.kind).toBe('raw')
  })
})

describe('latestTranscriptId', () => {
  it('retorna o id do transcript mais recente (por mtime), ignorando não-jsonl', () => {
    const cfgDir = mkdtempSync(join(tmpdir(), 'cfg-'))
    const projPath = '/tmp/meu-proj'
    const dir = join(cfgDir, 'projects', encodeCwd(projPath))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'antigo.jsonl'), '{}')
    writeFileSync(join(dir, 'recente.jsonl'), '{}')
    writeFileSync(join(dir, 'nota.txt'), 'não sou transcript')
    // mtimes determinísticos: antigo < recente
    utimesSync(join(dir, 'antigo.jsonl'), new Date(1000000), new Date(1000000))
    utimesSync(join(dir, 'recente.jsonl'), new Date(2000000), new Date(2000000))
    expect(latestTranscriptId(cfgDir, projPath)).toBe('recente')
  })

  it('pula os ids excluídos: a conversa do terminal vizinho não conta', () => {
    const cfgDir = mkdtempSync(join(tmpdir(), 'cfg-'))
    const projPath = '/tmp/pasta-compartilhada'
    const dir = join(cfgDir, 'projects', encodeCwd(projPath))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'minha.jsonl'), '{}')
    writeFileSync(join(dir, 'do-vizinho.jsonl'), '{}')
    utimesSync(join(dir, 'minha.jsonl'), new Date(1000000), new Date(1000000))
    utimesSync(join(dir, 'do-vizinho.jsonl'), new Date(2000000), new Date(2000000))
    expect(latestTranscriptId(cfgDir, projPath)).toBe('do-vizinho')
    expect(latestTranscriptId(cfgDir, projPath, new Set(['do-vizinho']))).toBe('minha')
    // Excluir tudo é "abra conversa nova", não "devolva a do vizinho".
    expect(latestTranscriptId(cfgDir, projPath, new Set(['do-vizinho', 'minha']))).toBeNull()
  })

  it('pasta sem transcripts (ou inexistente) retorna null', () => {
    const cfgDir = mkdtempSync(join(tmpdir(), 'cfg-'))
    expect(latestTranscriptId(cfgDir, '/tmp/sem-nada')).toBeNull()
    expect(latestTranscriptId('/nao/existe', '/x')).toBeNull()
  })
})
