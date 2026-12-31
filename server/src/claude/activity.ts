import { randomUUID } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { dirname, relative, resolve, isAbsolute, sep } from 'node:path'
import type { ClaudeEvent } from './events.js'
import { declaredPaths } from '../undo/declared.js'

type Session = { projectId: number; localId: string; root: string; engine: string; tabId?: string }
type Turn = Session & {
  started: number
  last: number
  tools: Set<string>
  edits: Edits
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

// Um arquivo novo pode ainda não existir. Resolva o ancestral existente mais
// próximo, sem confundir um link quebrado com uma pasta a criar.
function realFile(file: string): string | undefined {
  if (file.length > 4096 || file.includes('\0')) return
  let parent = file
  for (let depth = 0; depth < 32; depth++) {
    try {
      return resolve(realpathSync.native(parent), relative(parent, file))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return
      try { if (lstatSync(parent, { throwIfNoEntry: false })) return } catch { return }
      parent = dirname(parent)
    }
  }
}

function inside(root: string, file: string) {
  const p = relative(root, file)
  return p && p !== '..' && !p.startsWith('..' + sep) && !isAbsolute(p) && p.length <= 500 ? p : undefined
}

type Evidence = 'intent' | 'observed' | 'uncertain'
type Edits = Session & { serial:number; pending: Map<string,Set<string>>; turnId?: number; writes: Map<string, Evidence>; shell: boolean }
let serial=0
function edits(s: Session, turnId?: number): Edits {
  const { projectId, localId, root, engine, tabId } = s
  return { projectId, localId, root, engine, tabId, turnId, serial:++serial, pending:new Map(), writes: new Map(), shell: false }
}

export interface Conflict {
  file: string
  sides: [Session, Session]
}

type Notice = {
  type:'file_overlap'; signalId:string; projectId:number; peerProjectId:number
  localId:string; peerId:string; path:string; at:number; evidence:Evidence
}
type RecordOfConflict = Conflict & {key:string; serials:number[]; notice:Notice}

export class Activity {
  // A interface recebe um identificador opaco. A rota de comparação não aceita caminhos.
  private conflicts = new Map<string,RecordOfConflict>()
  conflict(id:string) { return this.conflicts.get(id) }
  private byPair = new Map<string,string>()
  pending() { return Array.from(this.conflicts.values(),c=>c.notice) }
  private remove(c:RecordOfConflict) {
    this.byPair.delete(c.key)
    this.conflicts.delete(c.notice.signalId)
    this.publish({...c.notice,removed:true})
  }
  private forget(id:string) {
    for(const c of this.conflicts.values()) if(c.notice.evidence==='intent' &&
      c.sides.some(s=>s.localId===id)) this.remove(c)
  }

  private turns = new Map<string, Turn>()
  private reads = new Map<string, Map<string, Read>>()
  constructor(private publish: (msg: object) => void) {}

  // Os marcos chegam depois do status. Guarde só os metadados de até 64
  // trechos para cruzar os IDs do intervalo, nunca para comparar com turnos novos.
  private active = new Map<number, Edits>()
  private recent = new Map<number, Edits>()


  private retire(t: Edits) {
    t.pending.clear()
    if (!t.turnId) return
    this.active.delete(t.turnId)
    if (!t.shell && !t.writes.size) return
    if (this.recent.size >= 64) this.recent.delete(this.recent.keys().next().value!)
    this.recent.set(t.turnId, t)
  }
  private segment(id: number) {
    const current = this.active.get(id)
    if (current) return current
    const old = this.recent.get(id)
    // O resumo atrasado não deve pintar o turno seguinte da mesma sessão.
    return old && !this.turns.has(old.localId) ? old : undefined
  }
  private signal(t: Edits, other: Edits, file: string, evidence: Evidence, at: number) {
    if (other.localId === t.localId) return
    const a = inside(t.root, file), b = inside(other.root, file)
    if (!a || !b) return
    const key=[Math.min(t.serial,other.serial),Math.max(t.serial,other.serial),file].join(':')
    if(this.byPair.has(key))return
    const signalId = randomUUID()
    const side = ({localId,projectId,root,engine,tabId}: Session) => ({localId,projectId,root,engine,tabId})
    if (this.conflicts.size >= 2048) this.remove(this.conflicts.values().next().value!)
    const notice = {
      signalId, ...(a!==b && {localPath:a,peerPath:b}),
      type: 'file_overlap' as const, projectId: t.projectId, localId: t.localId, tabId: t.tabId, turnId: t.turnId,
      peerProjectId: other.projectId, peerId: other.localId, peerTabId: other.tabId, peerTurnId: other.turnId,
      path: a.length <= b.length ? a : b, evidence, at,
    }
    this.conflicts.set(signalId, { key, serials:[t.serial,other.serial], file, sides:[side(t),side(other)],notice })
    this.byPair.set(key,signalId)
    this.publish(notice)
  }

  private completed(t:Edits,id:string,failed:boolean,at:number){
    const files=t.pending.get(id)
    if(!files)return
    t.pending.delete(id)
    for(const file of files){
      if(t.writes.get(file)!=='intent')continue
      if(failed && Array.from(t.pending.values()).some(set=>set.has(file)))continue
      if(failed)t.writes.delete(file)
      else t.writes.set(file,'observed')
      for(const c of this.conflicts.values()){
        if(c.file!==file || !c.serials.includes(t.serial))continue
        if(failed)this.remove(c)
        else if(c.notice.evidence==='intent'){
          c.notice={...c.notice,evidence:'observed',at}
          this.publish(c.notice)
        }
      }
    }
  }

  // O diff já calculado para o resumo do desfazer só prova que o arquivo
  // mudou quando estes turnos estavam juntos. Não atribua a autoria ao shell.
  interval(id: number, peers: number[], top: string, path: string) {
    const t = this.segment(id)
    if (!t || (!t.shell && !t.writes.size)) return
    const file = resolve(top, path)
    if (!inside(top, file)) return
    for (const peer of peers) {
      const other = this.segment(peer)
      if (!other || (!this.active.has(id) && !this.active.has(peer))) continue
      const a = t.writes.has(file), b = other.writes.has(file)
      if ((a && b) || !(a || t.shell) || !(b || other.shell)) continue
      this.signal(t, other, file, 'uncertain', Date.now())
    }
  }

  start(s: Session, now = Date.now()) {
    if (this.turns.has(s.localId)) return
    this.forget(s.localId)
    this.turns.set(s.localId, {
      ...s,
      started: now,
      last: now,
      tools: new Set(),
      edits: edits(s),
      requests: new Map(),
    })
  }
  end(id: string) {
    const current = this.turns.get(id)
    if (current) {this.retire(current.edits);this.forget(id)}
    this.turns.delete(id)
  }
  clear(id: string) {
    this.end(id)
    this.forget(id)
    this.reads.delete(id)
    for (const [key, t] of this.recent) if (t.localId === id) this.recent.delete(key)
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
  observe(id: string, event: ClaudeEvent, now = Date.now(), turnId?: number) {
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
        this.completed(t.edits,b.tool_use_id,!!b.is_error,now)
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
      if (b.type !== 'tool_use') continue
      if (turnId && turnId !== t.edits.turnId) {
        this.retire(t.edits)
        t.edits = edits(t, turnId)
        this.active.set(turnId, t.edits)
      }
      if (!b.id) continue
      // Codex publishes normalized tool calls only at item completion.
      if (t.engine !== 'codex') t.tools.add(b.id)
      if (t.engine === 'codex' && b.name === 'shell') {
        const range = codexRead(event.raw, t.root)
        if (range) {
          t.requests.set(b.id, { ...range, at: t.started })
          continue
        }
      }
      if (/^(bash|shell|run_shell_command|exec_command|powershell)$/i.test(b.name ?? '')) {
        const cmd = (b.input as {command?:unknown})?.command
        if (typeof cmd !== 'string' || !/^(?:cat|head|tail|ls|wc|stat) [\w./ -]+$/.test(cmd)) t.edits.shell = true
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
    if (event.kind !== 'assistant' || !event.message.content.some(b => b.type === 'tool_use')) return
    const e = t.edits
    for(const b of event.message.content){
      if(b.type!=='tool_use')continue
      const observed = t.engine === 'codex' &&
        b.name === 'file_change' && (b.input as { status?: string })?.status === 'completed'
      for (const input of declaredPaths({...event,message:{...event.message,content:[b]}}, t.root)) {
        this.reads.get(id)?.delete(input)
        if (e.writes.size >= 512) continue
        const file = realFile(input)
        if (!file || !inside(t.root, file)) continue
        this.reads.get(id)?.delete(file)
        const known = e.writes.has(file)
        if (observed || !known) e.writes.set(file, observed ? 'observed' : 'intent')
        if(!observed && b.id && e.pending.size<512){
          const paths=e.pending.get(b.id)??new Set<string>()
          paths.add(file)
          e.pending.set(b.id,paths)
        }
        if (known) continue
        for (const other of this.turns.values()) {
          if (other === t) continue
          const peer = other.edits.writes.get(file)
          if (peer) this.signal(e, other.edits, file, observed || peer === 'observed' ? 'observed' : 'intent', now)
        }
      }
    }
  }
}
