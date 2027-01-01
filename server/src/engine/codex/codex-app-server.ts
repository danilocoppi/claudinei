import { agentEnv } from '../../agent-env.js'
import { spawn } from 'node:child_process'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { resolveBin } from '../available.js'
import { homedir } from 'node:os'
import type { createCreditHistory } from './credits.js'
import { withMarker } from '../../local-servers/marker.js'

export interface CodexMetadataSnapshot {
  models?: unknown[]
  configuredModel?: string
  configFailed?: boolean
  rateLimits?: unknown
  /** Chave efêmera, também usada pelo Race para comparar duas amostras. */
  accountHash?: string
  incomplete?: boolean
  /** Apenas account/read com login obrigatório e conta explicitamente nula. */
  authRejected?: boolean
  limitsFailed?: boolean
  catalogDenied?: boolean
  configDenied?: boolean
  /** O transporte terminou antes de a CLI responder sobre a conta. */
  accountUnanswered?: boolean
  loginUnanswered?: boolean
}

// A descoberta inicial do roteamento é do mesmo titular. Razões futuras
// ou ausentes continuam invalidando a consulta, inclusive sem params.
export function accountChanged(method: string, params?: { reason?: unknown }): boolean {
  return method === 'account/login/completed'
    || (method === 'account/updated' && params?.reason !== 'workspaceRoutingReady')
}

const secret = randomBytes(32)
function opaque(...parts: string[]): string {
  return createHmac('sha256', secret).update(JSON.stringify(parts)).digest('hex')
}

// Só metadados do arquivo. Mudança externa de login ou substituição do executável
// também invalida uma leitura em voo, mesmo sem notificação de sessão.
function stamp(path: string): string {
  try {
    const s = statSync(path, { bigint: true })
    return [s.dev, s.ino, s.size, s.ctimeNs].join(':')
  } catch { return '' }
}

export function codexInstallation(): string {
  const bin = process.env.CLAUDINEI_CODEX_BIN ?? 'codex'
  const path = resolveBin(bin)
  const home = process.env.CODEX_HOME ?? join(homedir(), '.codex')
  return opaque('installation', path ?? bin, path ? stamp(path) : '', home, stamp(join(home, 'auth.json')))
}

// A série de saldo preexistente deve atravessar reinícios. Sua chave privada
// nunca integra o snapshot, a identidade do catálogo ou a resposta do Race.
const balanceSeries = new WeakMap<CodexMetadataSnapshot, string>()
export function recordBalance(snapshot: CodexMetadataSnapshot, history: ReturnType<typeof createCreditHistory>, balance: number, at: number) {
  const key = balanceSeries.get(snapshot)
  if (key) return history(key, balance, at)
}

/**
 * Consultas de metadados via o protocolo oficial, usando o login da própria CLI.
 * Não abre thread/turno. O processo dura só esta consulta, com teto de tempo e
 * saída; falhas de um método não descartam as respostas dos demais.
 * https://learn.chatgpt.com/docs/app-server
 */
export function readCodexMetadata(opts: {
  bin?: string; args?: string[]; timeoutMs?: number; limitsOnly?: boolean
  signal?: AbortSignal
  onAccount?: (identity?: string) => void
} = {}): Promise<CodexMetadataSnapshot> {
  return new Promise((resolve) => {
    if (opts.signal?.aborted) return resolve({ incomplete: true })
    const proc = spawn(opts.bin ?? process.env.CLAUDINEI_CODEX_BIN ?? 'codex', opts.args ?? ['app-server'], {
      cwd: homedir(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
      // Consulta de metadados, fora de terminal: nunca herda o marcador do serviço.
      env: withMarker({ ...agentEnv(), PKG_EXECPATH: '' }, undefined),
    })
    let snapshot: CodexMetadataSnapshot = {}
    let retried = false
    const pending = new Map<number, string>([[0, 'initialize']])
    let nextId = 1
    let done = false
    let buffer = ''
    let bytes = 0
    const models: unknown[] = []
    const cursors = new Set<string>()
    let killTimer: ReturnType<typeof setTimeout> | undefined
    const finish = (discard?: 'changed') => {
      if (done) return
      done = true
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', abort)
      proc.stdin.end()
      proc.kill('SIGTERM')
      if (proc.exitCode === null && proc.signalCode === null) {
        killTimer = setTimeout(() => proc.kill('SIGKILL'), 1_000)
        killTimer.unref()
      }
      if (discard === 'changed') return resolve({ incomplete: true })
      if (snapshot.authRejected) return resolve({ authRejected: true })
      for (const method of pending.values()) {
        if (method === 'account/read') snapshot.loginUnanswered = true
        if (method === 'account/rateLimits/read') snapshot.limitsFailed = true
        if (method === 'initialize' || method === 'account/rateLimits/read') snapshot.accountUnanswered = true
        if (method === 'model/list') snapshot.incomplete = true
        if (method === 'config/read') snapshot.configFailed = true
      }
      resolve(snapshot)
    }
    const abort = () => finish('changed')
    opts.signal?.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(finish, opts.timeoutMs ?? 10_000)
    const send = (message: object) => { if (!done) proc.stdin.write(`${JSON.stringify(message)}\n`) }
    const request = (method: string, params?: object) => {
      const id = nextId++
      pending.set(id, method)
      send({ id, method, ...(params ? { params } : {}) })
    }
    const query = () => {
      if (!opts.limitsOnly) request('account/read', { refreshToken: false })
      if (!opts.limitsOnly) request('model/list', { includeHidden: false, limit: 100 })
      request('account/rateLimits/read')
      if (!opts.limitsOnly) request('config/read', { includeLayers: false })
    }
    proc.on('error', () => finish())
    proc.stdin.on('error', () => finish())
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
        if (accountChanged(msg?.method, msg?.params)) {
          opts.onAccount?.()
          // Antes de initialize ainda não há consulta. Depois, tente só uma
          // vez no mesmo processo e prazo. IDs antigos deixam de ser aceitos.
          if (pending.has(0)) continue
          if (retried) { finish('changed'); return }
          retried = true
          pending.clear()
          cursors.clear()
          models.length = 0
          snapshot = {}
          query()
          continue
        }
        if (!msg || !pending.has(msg.id) || msg.method) continue
        const method = pending.get(msg.id)
        pending.delete(msg.id)
        if (msg.error && ([401, 403].includes(msg.error.code) ||
          /unauthorized|forbidden|authentication (?:failed|required)|invalid (?:access )?token|\bHTTP(?: status)?[ :]+40[13]\b/i.test(msg.error.message))) {
          // Nem mesmo um 401 de uma consulta comprova logout. Ainda esperamos
          // a resposta de account/read e eventual mudança de identidade.
          if (method === 'model/list') snapshot.catalogDenied = true
          if (method === 'config/read') snapshot.configDenied = true
        }
        const r = msg.error ? undefined : msg.result
        if (method === 'initialize') {
          if (!r) { finish(); return }
          send({ method: 'initialized', params: {} })
          query()
        } else if (method === 'account/read') {
          if (!r && msg.error?.code !== -32601) snapshot.loginUnanswered = true
          if (r?.requiresOpenaiAuth === true && r.account === null) {
            snapshot.authRejected = true
            opts.onAccount?.()
          }
        } else if (method === 'model/list' && Array.isArray(r?.data)) {
          for (const row of r.data) models.push(row)
          if (typeof r.nextCursor === 'string' && r.nextCursor) {
            if (!cursors.has(r.nextCursor) && cursors.size < 20) {
              cursors.add(r.nextCursor)
              request('model/list', { includeHidden: false, limit: 100, cursor: r.nextCursor })
            } else snapshot.incomplete = true
          } else if (r.hasMore === true || r.complete === false || r.truncated === true
            || (r.nextCursor != null && r.nextCursor !== '')) snapshot.incomplete = true
          else snapshot.models = models
        } else if (method === 'model/list') {
          snapshot.incomplete = true
        } else if (method === 'account/rateLimits/read' && r) {
          // Separa séries locais sem gravar o identificador nem os créditos resgatáveis.
          if (typeof r.accountId === 'string' && r.accountId.trim()) {
            snapshot.accountHash = opaque('account', r.accountId)
            if (!opts.limitsOnly) balanceSeries.set(snapshot, createHash('sha256').update(r.accountId).digest('hex'))
          }
          opts.onAccount?.(snapshot.accountHash)
          snapshot.rateLimits = { rateLimits: r.rateLimits, rateLimitsByLimitId: r.rateLimitsByLimitId }
        } else if (method === 'account/rateLimits/read') {
          snapshot.limitsFailed = true
          opts.onAccount?.()
        } else if (method === 'config/read') {
          if (!r?.config) snapshot.configFailed = true
          else if (typeof r.config.model === 'string') snapshot.configuredModel = r.config.model
        }
        if (pending.size === 0) finish()
      }
    })
    send({ id: 0, method: 'initialize', params: { clientInfo: { name: 'claudinei', version: '1.0.0' } } })
  })
}
