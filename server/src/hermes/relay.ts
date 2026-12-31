import { createConnection } from 'node:net'
import { line, proof, matches } from './bridge-auth.js'
// O cliente só abre stdin após autenticação mútua. Até esse ponto o Hermes
// tradicional pode ser iniciado sem perder nem repetir uma chamada.
export async function connectBridge(
  path: string,
  opts: { tabId?:string; projectId: number; serviceTokenFile: string; compactCatalog: boolean; engine?: 'codex' | 'claude' },
) {
  const s = createConnection(path)
  s.on('error', () => s.destroy())
  s.setTimeout(6500, () => s.destroy())
  try {
    const nonce = await line(s)
    if (!/^[a-f0-9]{64}$/.test(nonce)) throw Error()
    // A identidade autenticada inclui o motor e o tipo de catálogo.
    const mode = opts.engine === 'claude' ? 2 : Number(opts.compactCatalog)
    const identity = opts.projectId + ' ' + mode + (opts.tabId ? ' '+opts.tabId : '')
    const challenge = nonce + ' ' + identity
    s.write(identity + ' ' + proof(opts.serviceTokenFile, challenge) + '\n')
    if (!matches(proof(opts.serviceTokenFile, 'ok ' + challenge), await line(s))) throw Error()
    s.setTimeout(0)
    return s
  } catch (err) {
    s.destroy()
    throw err
  }
}

export async function relay(): Promise<boolean> {
  const bridgeArg = process.argv.indexOf('--bridge')
  const engine = process.env.CLAUDINEI_ENGINE
  if (bridgeArg > 0 && (engine === 'codex' || engine === 'claude') && process.env.CLAUDINEI_SERVICE_TOKEN_FILE) {
    const socket = await connectBridge(process.argv[bridgeArg + 1], {
      engine, tabId:process.env.CLAUDINEI_TAB_ID,
      projectId: Number(process.env.CLAUDINEI_PROJECT_ID),
      serviceTokenFile: process.env.CLAUDINEI_SERVICE_TOKEN_FILE,
      compactCatalog: process.env.CLAUDINEI_CODEX_CATALOG === 'compact',
    }).catch(() => undefined)
    if (socket) {
      socket.once('close', () => {
        process.stdin.unpipe(socket)
        process.stdin.pause()
      })
      process.stdout.on('error', () => socket.destroy())
      process.stdin.on('error', () => socket.destroy())
      process.stdin.pipe(socket).pipe(process.stdout)
      return true
    }
  }
  return false
}
