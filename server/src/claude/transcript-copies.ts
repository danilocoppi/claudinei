import { open } from 'node:fs/promises'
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

/** O `uuid` do registro, quando a linha tem mais de um campo com esse nome. Linha quebrada não tem identidade. */
async function recordUuid(fh: Handle, start: number, end: number): Promise<string | null> {
  try {
    const uuid = JSON.parse((await readRange(fh, start, end)).toString('utf8'))?.uuid
    return typeof uuid === 'string' ? uuid : null
  } catch (err) {
    if ((err as NodeJS.ErrnoException).syscall) throw err
    return null
  }
}

/** Os blocos de linhas cujo `uuid` já apareceu antes. Linha sem `uuid` entre duas cópias faz parte do bloco. */
async function scanCopies(fh: Handle, size: number, chunkBytes: number): Promise<CopiedRange[]> {
  const seen = new Set<string>()
  const ranges: CopiedRange[] = []
  let block: CopiedRange | null = null
  let lineStart = 0
  let uuid: string | null = null
  /** Quantos campos `uuid` a linha já mostrou, e o byte de onde procurar o próximo. */
  let fields = 0
  let next = 0
  const maxKeep = UUID_FIELD.length + UUID_LENGTH - 1

  await forEachChunk(fh, 0, size, chunkBytes, maxKeep, async (buf, base) => {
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
      if (fields > 1) uuid = await recordUuid(fh, lineStart, end)
      if (uuid !== null) {
        if (!seen.has(uuid)) {
          seen.add(uuid)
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
  return ranges
}

/** `mark`: os últimos bytes lidos. Se mudaram, o arquivo é outro e a varredura recomeça. */
interface Scanned { size: number; mark: Buffer; ranges: CopiedRange[] }
const MARK_BYTES = 4096

/** Por arquivo, a última varredura; quem chega durante uma espera por ela. */
const scans = new Map<string, Promise<Scanned | null>>()
const MAX_SCANS = 500

async function scan(file: string, previous: Scanned | null, chunkBytes: number): Promise<Scanned | null> {
  let fh
  try { fh = await open(file, 'r') } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  try {
    const { size } = await fh.stat()
    const markOf = (end: number) => readRange(fh, Math.max(0, end - MARK_BYTES), end)
    // Arquivo encurtado também cai aqui: não há bytes para comparar.
    const same = previous !== null && previous.mark.equals(await markOf(previous.size))
    // O transcript só cresce no fim, e só uma fronteira nova traz cópias novas.
    // Recua um pouco: a fronteira podia estar escrita pela metade.
    const from = same ? Math.max(0, previous.size - BOUNDARY_BYTES.length) : 0
    const ranges = await hasBoundary(fh, from, size, chunkBytes) ? await scanCopies(fh, size, chunkBytes) : same ? previous.ranges : []
    return { size, mark: await markOf(size), ranges }
  } finally {
    await fh.close().catch(() => { /* já fechado/sumiu */ })
  }
}

/**
 * Os blocos copiados do transcript, em ordem. A primeira vez lê o arquivo em
 * pedaços (703 MB em 0,4 s); depois, só o que foi acrescentado.
 */
export async function copiedRanges(file: string, opts: { chunkBytes?: number } = {}): Promise<CopiedRange[]> {
  const current = (scans.get(file) ?? Promise.resolve(null)).catch(() => null).then((p) => scan(file, p, opts.chunkBytes ?? CHUNK))
  scans.delete(file)
  scans.set(file, current)
  if (scans.size > MAX_SCANS) scans.delete(scans.keys().next().value!)
  return (await current)?.ranges ?? []
}

/** `readLinesBefore` do transcript do Claude, sem as cópias. `maxBytes` conta só o que é lido. */
async function transcriptLinesBefore(file: string, before: number | undefined, maxBytes: number): Promise<LinesBefore> {
  let ranges: CopiedRange[] | undefined
  if (before === undefined) {
    // O fim da conversa é o que mais se lê. Sem fronteira nele, não paga a
    // varredura: a CLI grava o bloco e a fronteira em seguida, no fim da
    // compactação (nenhum registro entre os dois, nos 48 medidos).
    const tail = await readLinesBefore(file, undefined, maxBytes)
    if (!tail.lines.some((l) => l.text.includes(BOUNDARY))) return tail
    ranges = await copiedRanges(file)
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
    const r = await readLinesBefore(file, end, budget, floor)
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
  return readPositionedTail(file, parseLines, { ...opts, readLines: transcriptLinesBefore })
}
