import { randomBytes } from 'node:crypto'
import { mkdtempSync, chmodSync, rmdirSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Transform } from 'node:stream'

import { line, proof, matches } from './bridge-auth.js'

// O SDK armazena cada linha até o delimitador. Limitar o tamanho antes
// desse buffer para que um cliente malformado só encerre sua conexão.
function boundedInput(socket: Socket) {
  let bytes = 0
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      let start = 0
      while (start < chunk.length) {
        const end = chunk.indexOf(10, start)
        bytes += (end < 0 ? chunk.length : end) - start
        if (bytes > 8 * 1024 * 1024) {
          socket.destroy()
          cb()
          return
        }
        if (end < 0) break
        bytes = 0
        start = end + 1
      }
      cb(null, chunk)
    },
  })
}

export async function startBridge(opts: {
  api: string
  serviceTokenFile: string
  hasProject: (id: number) => boolean
}) {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-'))
  const path = join(dir, 'h')
  const clients = new Set<Socket>()
  const accept = async (s: Socket) => {
    const nonce = randomBytes(32).toString('hex')
    s.write(nonce + '\n')
    const parts = /^([1-9]\d{0,15}) ([012])(?: ([0-9a-f-]{36}))? ([0-9a-f]{64})$/.exec(await line(s))
    if (!parts) throw Error()
    const projectId = Number(parts[1])
    const challenge = nonce + ' ' + parts[1] + ' ' + parts[2] + (parts[3] ? ' '+parts[3] : '')
    if (
      !matches(proof(opts.serviceTokenFile, challenge), parts[4]) ||
      !Number.isSafeInteger(projectId) ||
      !opts.hasProject(projectId)
    )
      throw Error()
    const { runHermes } = await import('./run-hermes.js')
    if (s.destroyed) return
    const input = boundedInput(s)
    s.once('close', () => input.destroy())
    await runHermes({
      api: opts.api,
      serviceTokenFile: opts.serviceTokenFile,
      engine: parts[2] === '2' ? 'claude' : 'codex',
      projectId, tabId:parts[3],
      compactCatalog: parts[2] === '1',
      input,
      output: s,
    })
    if (s.destroyed) return
    s.setTimeout(0)
    s.write(proof(opts.serviceTokenFile, 'ok ' + challenge) + '\n')
    s.pipe(input)
  }
  const server = createServer((s) => {
    clients.add(s)
    s.once('close', () => clients.delete(s))
    s.on('error', () => s.destroy())
    s.setTimeout(6000, () => s.destroy())
    void accept(s).catch(() => s.destroy())
  })
  server.maxConnections = 256
  const dispose = () => {
    for (const s of clients) s.destroy()
    server.close()
    try {
      rmdirSync(dir)
    } catch {
      /* já removido */
    }
  }
  try {
    if (Buffer.byteLength(path) > 100) throw Error('socket path too long')
    await new Promise<void>((resolve, reject) => {
      server.on('error', reject)
      server.listen(path, () => resolve())
    })
    chmodSync(path, 0o600)
    return { path, dispose }
  } catch (err) {
    dispose()
    throw err
  }
}
