import { open, stat } from 'node:fs/promises'
import { readLinesBefore, readPositionedTail, type LinesBefore, type PositionedLine, type PositionedTailOptions } from '../tail.js'

/**
 * As cópias dentro do transcript do Claude.
 *
 * Ao compactar, a CLI pode regravar no fim do arquivo blocos inteiros da
 * conversa antiga, com os mesmos `uuid`, e só então a fronteira
 * (`compact_boundary`). Medido: 48 blocos em 9 de 324 conversas, de 12 a 6.492
 * registros, alguns repetidos 6 vezes. Lidas como mensagens novas, as cópias
 * repetem trechos no chat e na busca e fazem "Editar a partir daqui" cortar a
 * conversa em outra mensagem de mesmo texto.
 *
 * O original fica onde está; a leitura pula a cópia. As posições continuam
 * sendo os bytes do arquivo.
 */

/** Bytes `[start, end)` de um bloco copiado, sempre em linhas inteiras. */
export interface CopiedRange { start: number; end: number }

const NL = 0x0a
const CHUNK = 8 * 1024 * 1024
/**
 * Dentro de um texto as aspas vêm escapadas, então isto só casa com um campo. Quase
 * sempre é o do registro (990 mil linhas, nenhuma com mais de um); a entrada ou o
 * resultado de uma ferramenta pode ter outro, e aí quem decide é o JSON da linha.
 */
const UUID_FIELD = Buffer.from('"uuid":"')
const UUID_LENGTH = 36
/** Toda cópia vem antes de uma fronteira: sem fronteira no trecho, não há cópia nele. */
const BOUNDARY = '"compact_boundary"'
const BOUNDARY_BYTES = Buffer.from(BOUNDARY)

type Handle = Awaited<ReturnType<typeof open>>

async function readRange(fh: Handle, from: number, to: number): Promise<Buffer> {
  const buf = Buffer.allocUnsafe(to - from)
  const { bytesRead } = await fh.read(buf, 0, buf.length, from)
  return buf.subarray(0, bytesRead)
}

/** Percorre `[from, to)` em pedaços; `visit` devolve quantos bytes do fim quer rever junto do pedaço seguinte. */
async function forEachChunk(
  fh: Handle, from: number, to: number, chunkBytes: number, maxKeep: number,
  visit: (buf: Buffer, base: number) => number | 'stop' | Promise<number>,
): Promise<void> {
  const buf = Buffer.allocUnsafe(maxKeep + Math.min(chunkBytes, Math.max(0, to - from)))
  let kept = 0
  let pos = from
  while (pos < to) {
    const { bytesRead } = await fh.read(buf, kept, Math.min(buf.length - kept, to - pos), pos)
    if (bytesRead === 0) return
    const filled = kept + bytesRead
    const keep = await visit(buf.subarray(0, filled), pos - kept)
    if (keep === 'stop') return
    pos += bytesRead
    buf.copyWithin(0, filled - keep, filled)
    kept = keep
  }
}

async function hasBoundary(fh: Handle, from: number, to: number, chunkBytes: number): Promise<boolean> {
  let found = false
  const overlap = BOUNDARY_BYTES.length - 1
  await forEachChunk(fh, from, to, chunkBytes, overlap, (buf) => {
    found = buf.includes(BOUNDARY_BYTES)
    return found ? 'stop' : Math.min(overlap, buf.length)
  })
  return found
}

// A primeira ocorrência também pode ser um UUID interno sem UUID próprio.
// Só nas colisões (ou vários campos na linha) vale pagar o JSON.parse.
function recordUuid(buf: Buffer, start: number, end: number): string | null {
  try {
    const uuid = JSON.parse(buf.toString('utf8', start, end))?.uuid
    return typeof uuid === 'string' ? uuid : null
  } catch { return null }
}

interface CopyIndex {
  // Primeira linha ainda não processada (pode ter ficado incompleta).
  from: number
  seen: Map<string, CopiedRange | true>
  inBlock: boolean
}

/** Os blocos de linhas cujo `uuid` já apareceu antes. Linha sem `uuid` entre duas cópias faz parte do bloco. */
async function scanCopies(
  fh: Handle, size: number, chunkBytes: number, index: CopyIndex, previous: CopiedRange[],
): Promise<CopiedRange[]> {
  // true = identidade já confirmada. A posição permite conferir o original
  // quando a primeira cópia chegar, sem guardar o texto do histórico.
  const { seen, from } = index
  let window: Buffer = Buffer.alloc(0)
  let offset = 0
  const verify = async (start: number, end: number) => {
    // As cópias vêm em sequência. Uma leitura por bloco, não uma por linha.
    if (start < offset || end > offset + window.length) {
      offset = start
      window = await readRange(fh, start, Math.min(size, Math.max(end, start + 1024 * 1024)))
    }
    return recordUuid(window, start - offset, end - offset)
  }
  const ranges = previous.slice()
  // Nunca altera um intervalo já entregue a outro leitor.
  let block: CopiedRange | null = index.inBlock ? { ...ranges[ranges.length - 1] } : null
  if (block) ranges[ranges.length - 1] = block
  let lineStart = from
  let uuid: string | null = null
  /** Quantos campos `uuid` a linha já mostrou, e o byte de onde procurar o próximo. */
  let fields = 0
  let next = from
  const maxKeep = UUID_FIELD.length + UUID_LENGTH - 1

  await forEachChunk(fh, from, size, chunkBytes, maxKeep, async (buf, base) => {
    let i = next - base
    // O próximo campo do pedaço: procurado uma vez, serve às linhas até chegar nele.
    let field = buf.indexOf(UUID_FIELD, i)
    for (;;) {
      const nl = buf.indexOf(NL, i)
      const lineEnd = nl === -1 ? buf.length : nl
      while (field !== -1 && field < lineEnd) {
        const at = field + UUID_FIELD.length
        if (nl === -1 && at + UUID_LENGTH > lineEnd) break // o valor termina no próximo pedaço
        if (fields++ === 0) uuid = buf.toString('latin1', at, Math.min(at + UUID_LENGTH, lineEnd))
        i = at
        field = buf.indexOf(UUID_FIELD, at)
      }
      // Linha sem fim no pedaço: continua no próximo. Uma sem `\n` no fim do
      // arquivo ainda está sendo escrita e fica para a próxima leitura.
      if (nl === -1) {
        const keep = Math.min(maxKeep, buf.length - i)
        next = base + buf.length - keep
        return keep
      }
      const end = base + nl + 1
      const check = fields > 1 || (uuid !== null && seen.has(uuid))
      if (check) uuid = lineStart >= base ? recordUuid(buf, lineStart - base, nl) : await verify(lineStart, end)
      if (uuid !== null) {
        const first = seen.get(uuid)
        let duplicate = first === true
        if (first && first !== true) {
          const original = first.start >= base ? recordUuid(buf, first.start - base, first.end - base)
            : await verify(first.start, first.end)
          duplicate = original === uuid
        }
        if (check) seen.set(uuid, true)
        else seen.set(uuid, { start: lineStart, end })
        if (!duplicate) {
          block = null
        } else if (block) {
          block.end = end
        } else {
          block = { start: lineStart, end }
          ranges.push(block)
        }
      }
      uuid = null
      fields = 0
      lineStart = end
      i = nl + 1
    }
  })
  index.from = lineStart
  index.inBlock = block !== null
  return ranges
}

/** `mark`: os últimos bytes lidos. Se mudaram, o arquivo é outro e a varredura recomeça. */
interface Scanned {
  size: number; dev: number; ino: number; ctimeMs: number
  mark: Buffer; ranges: CopiedRange[]
}

// Os intervalos são pequenos. A tabela de UUIDs é maior e só fica para
// arquivos recentes, com orçamento global. Sem ela a próxima compactação
// faz a varredura completa. A chave é a versão exata, não o nome do arquivo.
const indexes = new Map<Scanned, CopyIndex>()
const MAX_IDENTITIES = 160_000
let retained = 0
function takeIndex(key: Scanned): CopyIndex | undefined {
  const index = indexes.get(key)
  if (index) {
    indexes.delete(key)
    retained -= index.seen.size
  }
  return index
}
function retainIndex(key: Scanned, index: CopyIndex): void {
  if (index.seen.size > MAX_IDENTITIES || !index.seen.size) return
  indexes.set(key, index)
  retained += index.seen.size
  while (retained > MAX_IDENTITIES || indexes.size > 16) takeIndex(indexes.keys().next().value!)
}
const MARK_BYTES = 4096

/** Por arquivo, a última varredura; quem chega durante uma espera por ela. */
const scans = new Map<string, Promise<Scanned | null>>()
const MAX_SCANS = 500

async function scan(file: string, previous: Scanned | null, chunkBytes: number, boundaryInTail: boolean): Promise<Scanned | null> {
  let fh
  try { fh = await open(file, 'r') } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  try {
    const { size, dev, ino, ctimeMs } = await fh.stat()
    const markOf = (end: number) => readRange(fh, Math.max(0, end - MARK_BYTES), end)
    const same = previous !== null && previous.dev === dev && previous.ino === ino
      && (size > previous.size || (size === previous.size && ctimeMs === previous.ctimeMs))
      && previous.mark.equals(await markOf(previous.size))
    if (same && size === previous.size) return previous
    // Uma leitura da cauda já provou que há fronteira: na primeira visita
    // evitamos ler o arquivo inteiro duas vezes. Depois basta testar o delta.
    const from = same ? Math.max(0, previous.size - BOUNDARY_BYTES.length) : 0
    const compacted = (!same && boundaryInTail) || await hasBoundary(fh, from, size, chunkBytes)
    let index = previous ? takeIndex(previous) : undefined
    if (!same) index = undefined
    let ranges = same ? previous.ranges : []
    if (compacted) {
      if (!index) {
        index = { from: 0, seen: new Map(), inBlock: false }
        ranges = []
      }
      ranges = await scanCopies(fh, size, chunkBytes, index, ranges)
    }
    const state = { size, dev, ino, ctimeMs, mark: await markOf(size), ranges }
    if (index) retainIndex(state, index)
    return state
  } finally {
    await fh.close().catch(() => { /* já fechado/sumiu */ })
  }
}

/**
 * Os blocos copiados do transcript, em ordem. Compartilha a leitura em curso.
 */
export async function copiedRanges(file: string, opts: { chunkBytes?: number; boundaryInTail?: boolean } = {}): Promise<CopiedRange[]> {
  const current = (scans.get(file) ?? Promise.resolve(null)).catch(() => null).then((p) => scan(file, p, opts.chunkBytes ?? CHUNK, !!opts.boundaryInTail))
  scans.delete(file)
  scans.set(file, current)
  if (scans.size > MAX_SCANS) scans.delete(scans.keys().next().value!)
  return (await current)?.ranges ?? []
}

/** `readLinesBefore` do transcript do Claude, sem as cópias. `maxBytes` conta só o que é lido. */
async function transcriptLinesBefore(file: string, before: number | undefined, maxBytes: number, remaining?: number, fromTail = false): Promise<LinesBefore> {
  let ranges: CopiedRange[] | undefined
  if (before === undefined) {
    // Se a cauda contém cópias e a versão não mudou, vá direto aos trechos
    // úteis. Evita decodificar uma janela inteira só para descartá-la depois.
    const cached = await scans.get(file)?.catch(() => null)
    if (cached?.ranges.length && cached.ranges[cached.ranges.length - 1].end > cached.size - maxBytes) {
      const current = await stat(file).catch(() => null)
      if (current && current.dev === cached.dev && current.ino === cached.ino
        && current.size === cached.size && current.ctimeMs === cached.ctimeMs) ranges = cached.ranges
    }
  }
  if ((before === undefined || fromTail) && !ranges) {
    // O fim da conversa é o que mais se lê. Sem fronteira nele, não paga a
    // varredura: a CLI grava o bloco e a fronteira em seguida, no fim da
    // compactação (nenhum registro entre os dois, nos 48 medidos).
    const tail = await readLinesBefore(file, before, maxBytes, 0, remaining)
    if (!tail.lines.some((l) => l.text.includes(BOUNDARY))) return tail
    ranges = await copiedRanges(file, { boundaryInTail: true })
    if (!ranges.some((r) => r.end > tail.start)) return tail
  }
  ranges ??= await copiedRanges(file)
  const parts: PositionedLine[][] = []
  let end = before
  let budget = maxBytes
  for (;;) {
    const limit = end ?? Infinity
    const inside = ranges.find((r) => r.start < limit && limit <= r.end)
    if (inside) end = inside.start
    const floor = ranges.filter((r) => r.end < (end ?? Infinity)).at(-1)?.end ?? 0
    const r = await readLinesBefore(file, end, budget, floor, remaining)
    if (r.start === end && !r.atStart) return { lines: parts.flat(), start: r.start, atStart: false }
    parts.unshift(r.lines)
    const last = r.lines.at(-1)
    if (last) budget -= last.pos + Buffer.byteLength(last.text) + 1 - r.start
    if (r.start > floor || floor === 0 || budget <= 0) return { lines: parts.flat(), start: r.start, atStart: r.atStart }
    end = floor
  }
}

/** `readPositionedTail` do transcript do Claude, sem as cópias. */
export function readTranscriptTail<T>(
  file: string, parseLines: (lines: PositionedLine[]) => T[], opts: Omit<PositionedTailOptions, 'readLines'>,
): Promise<{ items: T[]; start: number; atStart: boolean }> {
  let needsIndex = opts.before !== undefined
  return readPositionedTail(file, parseLines, { ...opts, readLines: async (path, before, size, remaining) => {
    const result = await transcriptLinesBefore(path, before, size, remaining, !needsIndex)
    // Antes de encontrar a primeira fronteira na cauda, nenhum bloco
    // anterior pode ser uma cópia sem sua fronteira nas linhas lidas.
    if (!needsIndex && result.lines.some(line => line.text.includes(BOUNDARY))) needsIndex = true
    return result
  } })
}
