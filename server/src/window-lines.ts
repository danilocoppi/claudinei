import type { FileHandle } from 'node:fs/promises'
import type { CopiedRange } from './claude/transcript-copies.js'

const CHUNK = 64 * 1024
export const SIDE_BYTES = 2 * 1024 * 1024
const SCAN_BYTES = 64 * 1024 * 1024

/** Limites menores só para ensaios locais. Nunca vêm da query. */
export interface ReadLimits { sideBytes?: number; scanBytes?: number }

interface WindowLine {
  pos: number
  end: number
  text: string
  omitted?: boolean
  partial?: boolean
}

export class ShortRead extends Error {}
export class ReadLimit extends Error {}

export interface LogReader extends ReadLimits {
  handle: FileHandle
  size: number
  ranges: CopiedRange[]
  signal?: AbortSignal
}

export async function bytes(reader: LogReader, at: number, length: number) {
  const buf = Buffer.allocUnsafe(length)
  for (let n = 0; n < length;) {
    reader.signal?.throwIfAborted()
    const { bytesRead } = await reader.handle.read(buf, n, length - n, at + n)
    if (!bytesRead) throw new ShortRead()
    n += bytesRead
  }
  reader.signal?.throwIfAborted()
  return buf
}

/**
 * Em ambos os sentidos o cursor normalmente separa linhas, na primeira posição da
 * próxima. No sentido inverso ignoramos o LF final e procuramos o anterior.
 * Só decodificamos depois de unir fragmentos, inclusive no EOF sem LF.
 */
export async function* windowLines(reader: LogReader, cursor: number, backwards: boolean, resume = false): AsyncGenerator<WindowLine> {
  const { ranges, size } = reader
  const limit = reader.sideBytes ?? SIDE_BYTES
  let budget = limit
  let scan = reader.scanBytes ?? SCAN_BYTES
  if (limit < 1 || scan <= limit) throw new RangeError('invalid_window_limits')
  // Só uma continuação direcional pode começar dentro de uma linha. Seu
  // fragmento nunca chega ao parser, por menor que seja o trecho restante.
  let discard = resume
  let parts: Buffer[] = []
  let edge = cursor
  let index = ranges.findIndex(r => r.end > cursor)
  if (index < 0) index = ranges.length
  if (backwards) index--
  while (backwards ? cursor > 0 : cursor < size) {
    const skip = ranges[index]
    if (skip && cursor === (backwards ? skip.end : skip.start)) {
      edge = cursor = backwards ? skip.start : skip.end
      index += backwards ? -1 : 1
      continue
    }
    const stop = backwards ? skip?.end ?? 0 : skip?.start ?? size
    const pending = Math.abs(cursor - edge)
    // A linha incompleta ainda não consumiu o orçamento útil. Conservar no
    // máximo o necessário para decidir se ela é grande ou só não cabe aqui.
    if (!budget || (!discard && scan <= limit)) throw new ReadLimit()
    const n = Math.min(CHUNK, scan - pending, Math.abs(stop - cursor))
    if (n <= 0) throw new ReadLimit()
    const base = backwards ? cursor - n : cursor
    const data = await bytes(reader, base, n)
    cursor += backwards ? -n : n
    const line = (start: number, end: number, fragment: Buffer) => {
      const length = end - start
      if (discard || length > limit) {
        discard = false
        parts = []
        scan -= length
        const partial = resume
        resume = false
        return { pos: start, end, text: '', omitted: true, partial }
      }
      if (length > budget) throw new ReadLimit()
      budget -= length
      const buf = parts.length ? Buffer.concat(backwards ? [fragment, ...parts.reverse()] : [...parts, fragment]) : fragment
      parts = []
      return { pos: start, end, text: buf.toString('utf8', 0, buf.at(-1) === 10 ? buf.length - 1 : buf.length) }
    }
    if (backwards) {
      let right = n
      for (let i = data.lastIndexOf(10); i >= 0; i = i ? data.lastIndexOf(10, i - 1) : -1) {
        if (base + i + 1 === edge) continue
        yield line(base + i + 1, edge, data.subarray(i + 1, right))
        edge = base + i + 1
        right = i + 1
      }
      if (cursor === stop) {
        yield line(cursor, edge, data.subarray(0, right))
        edge = cursor
      } else if (!discard) parts.push(data.subarray(0, right))
    } else {
      let left = 0
      for (let i = data.indexOf(10); i >= 0; i = data.indexOf(10, left)) {
        yield line(edge, base + i + 1, data.subarray(left, i + 1))
        edge = base + i + 1
        left = i + 1
      }
      if (left < n) {
        if (cursor === stop) {
          yield line(edge, cursor, data.subarray(left))
          edge = cursor
        } else if (!discard) parts.push(data.subarray(left))
      }
    }
    const length = Math.abs(cursor - edge)
    if (length > limit) {
      discard = true
      parts = []
    }
    if (length && length === scan && discard) {
      // Fatia física exata. O próximo pedido retoma neste byte, sem ter
      // que guardar estado da visita no servidor.
      yield { pos: Math.min(edge, cursor), end: Math.max(edge, cursor), text: '', omitted: true, partial: true }
      throw new ReadLimit()
    }
  }
}
