import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { withMarker } from '../../local-servers/marker.js'

export interface CodexMetadataSnapshot {
  models?: unknown[]
  configuredModel?: string
  rateLimits?: unknown
  accountHash?: string
}

/**
 * Consultas de metadados via o protocolo oficial, usando o login da própria CLI.
 * Não abre thread/turno. O processo dura só esta consulta, com teto de tempo e
 * saída; falhas de um método não descartam as respostas dos demais.
 * https://learn.chatgpt.com/docs/app-server
 */
export function readCodexMetadata(opts: {
  bin?: string; args?: string[]; timeoutMs?: number; limitsOnly?: boolean
} = {}): Promise<CodexMetadataSnapshot> {
  return new Promise((resolve) => {
    const proc = spawn(opts.bin ?? process.env.CLAUDINEI_CODEX_BIN ?? 'codex', opts.args ?? ['app-server'], {
      cwd: homedir(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
      // Consulta de metadados, fora de terminal: nunca herda o marcador do serviço.
      env: withMarker({ ...process.env, PKG_EXECPATH: '' }, undefined),
    })
    const snapshot: CodexMetadataSnapshot = {}
    const pending = new Map<number, string>([[0, 'initialize']])
    let nextId = 1
    let done = false
    let buffer = ''
    let bytes = 0
    const models: unknown[] = []
    const cursors = new Set<string>()
    let killTimer: ReturnType<typeof setTimeout> | undefined
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      proc.stdin.end()
      proc.kill('SIGTERM')
      if (proc.exitCode === null && proc.signalCode === null) {
        killTimer = setTimeout(() => proc.kill('SIGKILL'), 1_000)
        killTimer.unref()
      }
      resolve(snapshot)
    }
    const timer = setTimeout(finish, opts.timeoutMs ?? 10_000)
    const send = (message: object) => { if (!done) proc.stdin.write(`${JSON.stringify(message)}\n`) }
    const request = (method: string, params?: object) => {
      const id = nextId++
      pending.set(id, method)
      send({ id, method, ...(params ? { params } : {}) })
    }
    proc.on('error', finish)
    proc.stdin.on('error', finish)
    proc.on('close', () => { finish(); clearTimeout(killTimer) })
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk: string) => {
      if (done) return
      bytes += Buffer.byteLength(chunk)
      if (bytes > 2 * 1024 * 1024) { finish(); return }
      buffer += chunk
      let end: number
      while (!done && (end = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        let msg: any
        try { msg = JSON.parse(line) } catch { continue }
        if (!msg || !pending.has(msg.id) || msg.method) continue
        const method = pending.get(msg.id)
        pending.delete(msg.id)
        const r = msg.error ? undefined : msg.result
        if (method === 'initialize') {
          if (!r) { finish(); return }
          send({ method: 'initialized', params: {} })
          if (!opts.limitsOnly) request('model/list', { includeHidden: false, limit: 100 })
          request('account/rateLimits/read')
          if (!opts.limitsOnly) request('config/read', { includeLayers: false })
        } else if (method === 'model/list' && Array.isArray(r?.data)) {
          models.push(...r.data)
          if (typeof r.nextCursor === 'string' && r.nextCursor) {
            if (!cursors.has(r.nextCursor) && cursors.size < 20) {
              cursors.add(r.nextCursor)
              request('model/list', { includeHidden: false, limit: 100, cursor: r.nextCursor })
            }
          } else snapshot.models = models
        } else if (method === 'account/rateLimits/read' && r) {
          // Separa séries locais sem gravar o identificador nem os créditos resgatáveis.
          if (typeof r.accountId === 'string' && r.accountId.trim()) {
            snapshot.accountHash = createHash('sha256').update(r.accountId).digest('hex')
          }
          snapshot.rateLimits = { rateLimits: r.rateLimits, rateLimitsByLimitId: r.rateLimitsByLimitId }
        } else if (method === 'config/read' && typeof r?.config?.model === 'string') {
          snapshot.configuredModel = r.config.model
        }
        if (pending.size === 0) finish()
      }
    })
    send({ id: 0, method: 'initialize', params: { clientInfo: { name: 'claudinei', version: '1.0.0' } } })
  })
}
