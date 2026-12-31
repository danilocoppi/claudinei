import type { AgentEvent } from './engine/types.js'
import { createHash, randomUUID } from 'node:crypto'
import { open, type FileHandle } from 'node:fs/promises'

interface Snapshot {
  identity: string
  size: number
  change: number
  mark: string
  generation: string
}

// Só metadados e um testemunho interno. O cliente recebe um nonce aleatório.
// Uma expulsão, como um reinício do servidor, invalida as referências antigas.
const versions = new Map<string, Snapshot>()

async function mark(handle: FileHandle, size: number, signal?: AbortSignal) {
  const hash = createHash('sha256')
  for (const start of size <= 4096 ? [0] : [0, size - 2048]) {
    signal?.throwIfAborted()
    const buf = Buffer.allocUnsafe(size <= 4096 ? size : 2048)
    const { bytesRead } = await handle.read(buf, 0, buf.length, start)
    hash.update(buf.subarray(0, bytesRead))
  }
  return hash.digest('base64')
}

export async function snapshot(file: string, handle: FileHandle, signal?: AbortSignal): Promise<Snapshot> {
  // Uma leitura concorrente pode publicar enquanto aguardamos o disco. Nesse caso
  // conferir de novo, sem substituir a versão mais recente pela anterior.
  for (;;) {
    signal?.throwIfAborted()
    const prev = versions.get(file)
    const { size, dev, ino, birthtimeMs, ctimeMs } = await handle.stat()
    const identity = [dev, ino, birthtimeMs].join('/')
    const same = prev && prev.identity === identity && (size === prev.size
      ? ctimeMs === prev.change
      : size > prev.size && prev.mark === await mark(handle, prev.size, signal))
    const stamp = same && size === prev.size ? prev : {
      identity, size, change: ctimeMs, mark: await mark(handle, size, signal),
      generation: same ? prev.generation : randomUUID(),
    }
    if (versions.get(file) !== prev) continue
    versions.delete(file)
    versions.set(file, stamp)
    if (versions.size > 1024) versions.delete(versions.keys().next().value!)
    return stamp
  }
}

export async function logGeneration(file: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const handle = await open(file, 'r')
  try { return (await snapshot(file, handle, signal)).generation }
  finally { await handle.close() }
}

// OpenCode entrega a conversa inteira em uma exportação. Comparar o prefixo
// anterior também detecta reordenação. Nenhuma mensagem fica no cache.
const exportsById = new Map<string, { length: number; digest: string; generation: string }>()
export function indexGeneration(key: string, events: AgentEvent[]) {
  const previous = exportsById.get(key)
  const hash = createHash('sha256')
  let same = false
  for (const [i, e] of events.entries()) {
    if (i === previous?.length) same = hash.copy().digest('base64') === previous.digest
    hash.update(JSON.stringify(e)).update('\n')
  }
  const digest = hash.digest('base64')
  if (previous?.length === events.length) same = digest === previous.digest
  const generation = previous && same ? previous.generation : randomUUID()
  exportsById.delete(key)
  exportsById.set(key, { generation, length: events.length, digest })
  if (exportsById.size > 256) exportsById.delete(exportsById.keys().next().value!)
  return generation
}
