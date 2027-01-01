import {readFileSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {eventTime} from '../../src/engine/event-time.js'
import {readLinesBefore} from '../../src/tail.js'
import {sessionDirOf,type TurnTokens} from '../../src/engine/kimi/kimi-history.js'
import {kimiHomeFor} from '../../src/engine/kimi/kimi-home.js'
/**
 * Tokens do ÚLTIMO turno, somados dos `step.end` do wire (o stdout do `kimi -p`
 * não expõe usage — só o arquivo tem). Convenção de `total` igual à do Codex:
 * entrada + saída + raciocínio, sem contar o cache lido.
 */
export async function readLastTurnTokens(projectPath: string, sessionId: string, since?:number): Promise<TurnTokens | undefined> {
  const dir = sessionDirOf(projectPath, sessionId)
  if (!dir) return undefined
  let text: string
  try { text = await readFile(join(dir, 'agents', 'main', 'wire.jsonl'), 'utf8') } catch { return undefined }

  const lines = text.split('\n')
  // Só o turno atual: recomeça a contagem a cada turn.prompt.
  let input = 0, cachedInput = 0, output = 0
  let vistos = 0, current=since===undefined
  for (const line of lines) {
    const s = line.trim(); if (!s) continue
    let o: any; try { o = JSON.parse(s) } catch { continue }
    if (o.type === 'turn.prompt') { current=since===undefined || (eventTime(o)??0)>=since; input = 0; cachedInput = 0; output = 0; vistos = 0; continue }
    if (o.type !== 'context.append_loop_event' || o.event?.type !== 'step.end') continue
    const u = o.event.usage
    if (!u) continue
    vistos++
    input += (u.inputOther ?? 0) + (u.inputCacheCreation ?? 0)
    cachedInput += u.inputCacheRead ?? 0
    output += u.output ?? 0
  }
  if (!current || vistos === 0) return undefined
  return { input, cachedInput, output, reasoning: 0, total: input + output }
}

/**
 * Antes do resume_hint a conversa mais recente pode ser de OUTRO terminal.
 * Sem identidade ou sem evidência legível, não autoriza repetir o pedido.
 * Examina a cauda uma vez e exige cobertura até o início da tentativa.
 */
export async function toolCalledSince(
  projectPath: string, sessionId: string | undefined, since: number, home = kimiHomeFor(projectPath),
): Promise<boolean | 'unknown'> {
  if (!sessionId) return 'unknown'
  try {
    const entry = readFileSync(join(home,'session_index.jsonl'),'utf8').trim().split('\n').reverse().map(line=>JSON.parse(line)).find(e=>e.sessionId===sessionId&&e.workDir===projectPath)
    if (!entry) return 'unknown'
    const file = join(entry.sessionDir, 'agents', 'main', 'wire.jsonl')
    const { lines, atStart } = await readLinesBefore(file, undefined, 4 * 1024 * 1024)
    if (!lines.length) return 'unknown'
    let covered = atStart
    for (const { text } of lines) {
      const raw = JSON.parse(text)
      const at = eventTime(raw)
      // Um timestamp em segundos inteiros pode ter perdido até 999 ms.
      const last = at === undefined ? undefined : at + (Number.isInteger(raw.time) && raw.time < 1e12 ? 999 : 0)
      if (last !== undefined && last < since) { covered = true; continue }
      if (raw.type !== 'context.append_loop_event' || raw.event?.type !== 'tool.call') continue
      if (last === undefined) return 'unknown'
      return true
    }
    return covered ? false : 'unknown'
  } catch { return 'unknown' }
}
