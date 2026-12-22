import { relative, resolve, isAbsolute, sep } from 'node:path'
import type { ClaudeEvent } from './events.js'
import { declaredPaths } from '../undo/declared.js'

type Session = { projectId: number; localId: string; root: string; engine: string }
type Turn = Session & {
  started: number
  last: number
  tools: Set<string>
  writes: Set<string>
  requests: Map<string, Read & { path: string }>
}
type Read = { at: number; start: number; end: number }

// Só leituras simples, com pasta e resultado conhecidos. Comandos compostos,
// expansão de variáveis, truncamento e redirecionamento não comprovam leitura.
function codexRead(raw: unknown, root: string) {
  const item = (raw as { item?: { type: string; command: string; cwd?: string; exitCode?: number } })?.item
  if (
    item?.type !== 'commandExecution' ||
    item.exitCode !== 0 ||
    !item.cwd ||
    resolve(item.cwd) !== root ||
    typeof item.command !== 'string'
  )
    return
  const command = item.command.replace(/^(?:\/bin\/)?(?:ba)?sh -lc (['"])(.*)\1$/, '$2')
  const match = /^(?:cat(?: --)?|sed -n ['"]?(\d+),(\d+)p['"]?) ([\w./-]+)$/.exec(command)
  if (!match || match[3].startsWith('-')) return
  const start = Number(match[1] ?? 1),
    end = Number(match[2] ?? Number.MAX_SAFE_INTEGER)
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) return
  return { path: resolve(root, match[3]), start, end }
}

export class Activity {
  private turns = new Map<string, Turn>()
  private reads = new Map<string, Map<string, Read>>()
  constructor(private publish: (msg: object) => void) {}

  start(s: Session, now = Date.now()) {
    if (!this.turns.has(s.localId))
      this.turns.set(s.localId, {
        ...s,
        started: now,
        last: now,
        tools: new Set(),
        writes: new Set(),
        requests: new Map(),
      })
  }
  end(id: string) {
    this.turns.delete(id)
  }
  clear(id: string) {
    this.end(id)
    this.reads.delete(id)
  }
  silent(id: string, now = Date.now()) {
    const t = this.turns.get(id)
    return t && !t.tools.size && now - t.last >= 600_000 ? Math.floor((now - t.last) / 60000) : 0
  }
  touch(id: string, now = Date.now()) {
    const turn = this.turns.get(id)
    if (turn) turn.last = now
  }
  seen(id: string, path: string, mtime: number) {
    const hit = this.reads.get(id)?.get(path)
    return hit && hit.at > mtime ? hit : undefined
  }
  observe(id: string, event: ClaudeEvent, now = Date.now()) {
    if (event.kind === 'system' && event.subtype === 'compact_boundary') {
      this.reads.delete(id)
      this.turns.get(id)?.requests.clear()
    }
    const t = this.turns.get(id)
    if (!t) return
    t.last = now
    if ((event.kind !== 'assistant' && event.kind !== 'user') || !Array.isArray(event.message.content)) return
    for (const b of event.message.content) {
      if (b.type === 'tool_result' && b.tool_use_id) {
        t.tools.delete(b.tool_use_id)
        const request = t.requests.get(b.tool_use_id)
        t.requests.delete(b.tool_use_id)
        if (request && !b.is_error && typeof b.content === 'string' && b.content.length) {
          let reads = this.reads.get(id)
          if (!reads) {
            reads = new Map()
            this.reads.set(id, reads)
          }
          if (reads.size >= 128) reads.delete(reads.keys().next().value!)
          const { path, ...range } = request
          // A ferramenta pode devolver menos linhas do que o solicitado.
          if (!/output truncated|tokens truncated|lines omitted/i.test(b.content)) {
            const count = b.content.trimEnd().split('\n').length
            reads.set(path, { ...range, end: Math.min(range.end, range.start + count - 1) })
          }
        }
      }
      if (b.type !== 'tool_use' || !b.id) continue
      // Codex publishes normalized tool calls only at item completion.
      if (t.engine !== 'codex') t.tools.add(b.id)
      if (t.engine === 'codex' && b.name === 'shell') {
        const range = codexRead(event.raw, t.root)
        if (range) t.requests.set(b.id, { ...range, at: t.started })
        continue
      }
      if (!/^(read|readfile|read_file)$/i.test(b.name ?? '')) continue
      const input = b.input as {
        file_path?: string
        filePath?: string
        path?: string
        offset?: number
        limit?: number
      } | null
      const path = input?.file_path ?? input?.filePath ?? input?.path
      if (typeof path !== 'string') continue
      const start = Number(input?.offset ?? 1),
        limit = Number(input?.limit ?? Number.MAX_SAFE_INTEGER - start)
      if (!Number.isSafeInteger(start) || start < 1 || !Number.isSafeInteger(limit) || limit < 1) continue
      t.requests.set(b.id, {
        path: resolve(t.root, path),
        at: now,
        start,
        end: start + Math.min(limit, Number.MAX_SAFE_INTEGER - start) - 1,
      })
    }
    if (event.kind !== 'assistant') return
    for (const file of declaredPaths(event, t.root)) {
      const path = relative(t.root, file)
      if (!path || path === '..' || path.startsWith('..' + sep) || isAbsolute(path) || path.length > 500) continue
      this.reads.get(id)?.delete(file)
      if (t.writes.size >= 512 || t.writes.has(file)) continue
      t.writes.add(file)
      for (const other of this.turns.values()) {
        if (other === t || other.root !== t.root || !other.writes.has(file)) continue
        this.publish({
          type: 'file_overlap',
          projectId: t.projectId,
          localId: id,
          peerId: other.localId,
          peerProjectId: other.projectId,
          path,
          at: now,
        })
      }
    }
  }
}
