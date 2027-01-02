import { Readable } from 'node:stream'
import { createWriteStream, existsSync, mkdirSync, readdirSync, lstatSync, lutimesSync, unlinkSync, openSync, closeSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { join, extname, resolve, sep } from 'node:path'
import { randomInt } from 'node:crypto'

const MAX_NAME = 80

/** Mantém só [a-zA-Z0-9._-]; remove '..'; trunca preservando a extensão; vazio → 'arquivo'. */
export function sanitizeName(name: string): string {
  let clean = name.replace(/\.\./g, '').replace(/[^a-zA-Z0-9._-]/g, '_')
  clean = clean.replace(/^[._]+/, '') // não começa com ponto (arquivo oculto) nem _
  if (!clean) return 'arquivo'
  if (clean.length > MAX_NAME) {
    const ext = extname(clean)
    clean = clean.slice(0, MAX_NAME - ext.length) + ext
  }
  return clean
}

/**
 * Sequência de 4 hex do processo: começa num ponto sorteado e anda um por
 * upload, então dois nomes do mesmo segundo nunca têm o mesmo sufixo (só
 * depois de 65 536 uploads naquele segundo).
 */
let seq = randomInt(0x10000)

const pad = (n: number, w = 2) => String(n).padStart(w, '0')

/**
 * Prefixo `AAAAMMDD-HHMMSS-hhhh-` (hora local). Não se repete nem depois que a
 * rotação apaga tudo: o contador `NNN-` antigo voltava a 001 com a pasta vazia,
 * e um anexo novo ganhava o nome de um apagado (um rascunho guardado com o
 * token antigo apontaria para o arquivo errado). Os arquivos `NNN-` que já
 * existem continuam onde estão e são achados pelo caminho, como sempre.
 */
function namePrefix(now: Date): string {
  seq = (seq + 1) % 0x10000
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `${date}-${time}-${seq.toString(16).padStart(4, '0')}`
}

export async function saveUpload(
  dir: string,
  name: string,
  stream: NodeJS.ReadableStream,
  opts: { now?: Date } = {},
): Promise<{ path: string; name: string }> {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  // 'wx' é exclusivo: se o nome já existir (sufixo que deu a volta no mesmo
  // segundo), recebe EEXIST e tenta o próximo — nunca sobrescreve.
  // A reserva do nome (openSync) acontece ANTES de qualquer leitura da
  // stream, então o retry nunca toca uma stream já parcialmente consumida.
  for (;;) {
    const finalName = `${namePrefix(opts.now ?? new Date())}-${sanitizeName(name)}`
    const path = join(dir, finalName)
    let fd: number
    try {
      fd = openSync(path, 'wx', 0o600) // reserva o nome atomicamente
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      continue // o nome já existe: o próximo da sequência
    }
    closeSync(fd)
    await pipeline(stream, createWriteStream(path)) // agora o nome é nosso
    return { path, name: finalName }
  }
}

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_AGE_MS = 30 * DAY_MS // anexo vive 30 dias: um rascunho guardado ainda acha o arquivo
const HARD_CAP = 5000 // teto de segurança contra disco cheio, não a regra do dia a dia

/**
 * Rotação por idade: apaga o que tem mtime anterior a `now - maxAgeMs` (padrão
 * 30 dias). Se ainda sobrar mais que `hardCap` (padrão 5000), apaga os mais
 * velhos excedentes.
 */
export function rotateUploads(
  dir: string,
  opts: { maxAgeMs?: number; hardCap?: number; now?: number } = {},
): void {
  if (!existsSync(dir)) return
  const maxAgeMs = opts.maxAgeMs ?? MAX_AGE_MS
  const hardCap = opts.hardCap ?? HARD_CAP
  const cutoff = (opts.now ?? Date.now()) - maxAgeMs
  const kept: Array<{ f: string; mtime: number }> = []
  for (const f of readdirSync(dir)) {
    let mtime: number
    try { mtime = lstatSync(join(dir, f)).mtimeMs } catch { continue /* sumiu no meio: ignora */ }
    if (mtime < cutoff) {
      try { unlinkSync(join(dir, f)) } catch { /* sumiu no meio: ok */ }
    } else if (!isBrowserShot(f)) {
      kept.push({ f, mtime })
    }
  }
  if (kept.length <= hardCap) return
  kept.sort((a, b) => b.mtime - a.mtime) // mais novos primeiro
  for (const { f } of kept.slice(hardCap)) {
    try { unlinkSync(join(dir, f)) } catch { /* sumiu no meio: ok */ }
  }
}

/**
 * Devolve, na ordem recebida, os caminhos que não existem. Caminho que resolve
 * fora de `dir` conta como ausente sem tocar o disco: a checagem não serve para
 * sondar o resto do sistema de arquivos.
 */
export function missingUploads(dir: string, paths: string[]): string[] {
  const root = resolve(dir) + sep
  return paths.filter((p) => {
    const abs = resolve(dir, p)
    if (!abs.startsWith(root)) return true
    return !existsSync(abs)
  })
}

// Uma captura já é citada quando o caminho é entregue ao agente. Se o
// orçamento estiver comprometido com citações recentes, devolve só a imagem.
const SHOT_NAME = /\d{8}-\d{6}-[0-9a-f]{4}-navegador\.png/
const isBrowserShot = (name: string) => name.match(SHOT_NAME)?.[0] === name

export function touchBrowserShots(dir: string, text: string): void {
  if (!text.includes('-navegador.png')) return
  const now = new Date()
  const matches = text.match(new RegExp(SHOT_NAME, 'g')) ?? []
  for (const name of new Set(matches.slice(0, 100))) {
    try { lutimesSync(join(dir, name), now, now) } catch { /* a referência pode já ter expirado */ }
  }
}

// Reserva os bytes antes do primeiro await. Enquanto a escrita está em
// curso a contagem pode ser conservadora, nunca menor que o total.
const reserved = new Map<string, { count: number; bytes: number }>()
export async function saveBrowserShot(dir: string, png: Buffer, maxBytes = 512 * 1024 * 1024): Promise<string | undefined> {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const pending = reserved.get(dir) ?? { count: 0, bytes: 0 }
  let bytes = pending.bytes
  let count = pending.count
  const cutoff = Date.now() - MAX_AGE_MS
  for (const name of readdirSync(dir)) {
    if (!isBrowserShot(name)) continue
    const path = join(dir, name)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat?.isFile()) continue
    if (stat.mtimeMs < cutoff) {
      try { unlinkSync(path); continue } catch { /* ainda ocupa espaço */ }
    }
    bytes += stat.size
    count++
  }
  if (count >= HARD_CAP || bytes + png.length > maxBytes) return
  pending.bytes += png.length
  pending.count++
  reserved.set(dir, pending)
  try {
    return (await saveUpload(dir, 'navegador.png', Readable.from(png))).path
  } finally {
    pending.bytes -= png.length
    if (!--pending.count) reserved.delete(dir)
  }
}
