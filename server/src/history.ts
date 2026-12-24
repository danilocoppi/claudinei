import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { MIN_ITEMS, type PositionedLine } from './tail.js'
import type { HistoryPage, HistoryPageOptions, PositionedEvent } from './history-page.js'
import { classifyLine } from './claude/parser.js'
import type { ApiMessage, ClaudeEvent } from './claude/events.js'
import { readTranscriptTail } from './claude/transcript-copies.js'
import { eventTime, withTime } from './engine/event-time.js'

export function encodeCwd(path: string): string {
  return path.replace(/[^a-zA-Z0-9]/g, '-')
}

export function transcriptPath(claudeConfigDir: string, projectPath: string, engineSessionId: string): string {
  return join(claudeConfigDir, 'projects', encodeCwd(projectPath), `${engineSessionId}.jsonl`)
}

/**
 * O transcript desta conversa existe em disco?
 *
 * `claude --resume <id>` morre com "No conversation found with session ID" quando
 * o `.jsonl` sumiu (limpeza do ~/.claude, máquina trocada). Chamar isto ANTES de
 * montar o `--resume` troca esse erro fatal por uma sessão nova.
 */
export function transcriptExists(claudeConfigDir: string, projectPath: string, engineSessionId: string): boolean {
  return existsSync(transcriptPath(claudeConfigDir, projectPath, engineSessionId))
}

/**
 * Id (basename sem .jsonl) do transcript mais recente da pasta do projeto —
 * é a conversa que `claude --continue` vai retomar. Null se não houver nenhum.
 */
export function latestTranscriptId(claudeConfigDir: string, projectPath: string, exclude?: ReadonlySet<string>): string | null {
  const dir = join(claudeConfigDir, 'projects', encodeCwd(projectPath))
  if (!existsSync(dir)) return null
  let best: { id: string; mtime: number } | null = null
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.jsonl')) continue
    const id = name.slice(0, -'.jsonl'.length)
    // Conversa de outro terminal da mesma pasta: não é candidata.
    if (exclude?.has(id)) continue
    try {
      const mtime = statSync(join(dir, name)).mtimeMs
      if (!best || mtime > best.mtime) best = { id, mtime }
    } catch { /* arquivo sumiu no meio: ignora */ }
  }
  return best?.id ?? null
}

// Async e pela CAUDA: o transcript passa de 200 MB numa sessão longa, e quem
// carrega o histórico quer os últimos 300 eventos, não o arquivo. Ler tudo
// também quebrava de vez acima de 2 GiB, devolvendo "conversa vazia" (o Codex
// chegou lá primeiro — ver src/tail.ts).
export async function readTranscript(claudeConfigDir: string, projectPath: string, engineSessionId: string): Promise<ClaudeEvent[]> {
  const file = transcriptPath(claudeConfigDir, projectPath, engineSessionId)
  const parse = (lines: PositionedLine[]) => {
    const events: ClaudeEvent[] = []
    for (const { text } of lines) {
      const evt = classifyTranscriptLine(text)
      if (evt) events.push(evt)
    }
    return events
  }
  return (await readTranscriptTail(file, parse, { minItems: MIN_ITEMS })).items
}

/** Os modos de `queued_command` que são mensagem ao agente; os outros (`bash`…) não são conversa. */
const QUEUED_MODES = new Set(['prompt', 'task-notification'])

/**
 * A mensagem que chegou com o turno andando: o CLI a entrega entre duas
 * ferramentas e a grava como `attachment` `queued_command`, e não como `user`
 * (medido: 1.670 de 1.675 registros vêm logo depois de um resultado de
 * ferramenta). Vale para o texto do operador, a tarefa de outro terminal e o
 * aviso de tarefa em segundo plano. O `isMeta` (recado de outra sessão) vem no
 * anexo; sobe para onde os leitores o procuram.
 *
 * Só na leitura do transcript: ao vivo, quem enviou já a mostrou.
 */
export function queuedPrompt(raw: unknown) {
  const obj = raw as { type?: unknown; isMeta?: unknown; isSidechain?: unknown; attachment?: Record<string, unknown> | null } | null
  if (obj?.type !== 'attachment' || obj.isSidechain) return null
  const att = obj.attachment
  if (att?.type !== 'queued_command' || !QUEUED_MODES.has(att.commandMode as string)) return null
  const content = att.prompt
  if (!(typeof content === 'string' || Array.isArray(content)) || content.length === 0) return null
  return { content: content as ApiMessage['content'], mode: att.commandMode, raw: att.isMeta ? { ...obj, isMeta: true } : obj }
}

function queuedMessage(raw: unknown): ClaudeEvent | null {
  const prompt = queuedPrompt(raw)
  if (!prompt) return null
  return withTime({
    kind: 'user',
    message: { role: 'user', content: prompt.content },
    midTurn: true,
    raw: prompt.raw,
  }, eventTime(raw))
}

/** Uma linha do transcript: a do stream, mais o que só o arquivo tem. Lixo → `null`. */
function classifyTranscriptLine(line: string): ClaudeEvent | null {
  const evt = classifyLine(line)
  if (!evt || evt.kind === 'parse_error') return null
  return evt.kind === 'raw' ? queuedMessage(evt.raw) ?? evt : evt
}

export function parseTranscriptText(text: string): ClaudeEvent[] {
  const events: ClaudeEvent[] = []
  for (const line of text.split('\n')) {
    const evt = classifyTranscriptLine(line)
    if (evt) events.push(evt)
  }
  return events
}

/** O mesmo parser, linha a linha, com o byte de cada linha no evento. */
export function parseTranscriptLines(lines: PositionedLine[]): PositionedEvent[] {
  const events: PositionedEvent[] = []
  for (const { text, pos } of lines) {
    const evt = classifyTranscriptLine(text)
    if (evt) events.push({ ...evt, pos })
  }
  return events
}

/** Uma página do transcript: os eventos antes de `opts.before`, de trás para a frente. */
export async function readTranscriptPage(
  claudeConfigDir: string, projectPath: string, engineSessionId: string, opts: HistoryPageOptions,
): Promise<HistoryPage> {
  const r = await readTranscriptTail(transcriptPath(claudeConfigDir, projectPath, engineSessionId), parseTranscriptLines, opts)
  return { events: r.items, start: r.start, atStart: r.atStart }
}
