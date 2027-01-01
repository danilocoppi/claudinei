import { agentEnv } from '../agent-env.js'
import { desktopEnv } from '../localApps.js'
import { execFile, spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { moduleDirname } from '../dirname.js'
import { isPackaged } from '../pkg-runtime.js'

const pactl = '/usr/bin/pactl'
const run = promisify(execFile)
const command = async (...args: string[]) =>
  (await run(pactl, args, { timeout: 1500, env: { ...desktopEnv(), LC_ALL: 'C' } })).stdout

export async function musicAvailable() {
  if (process.platform !== 'linux') return false
  try {
    await access(pactl, constants.X_OK)
    await command('info')
    return true
  } catch { return false }
}

interface Input {
  index: number
  volume: Record<string, { value: number }>
  properties: Record<string, string>
  mute: boolean
  corked: boolean
}

// Só fluxos identificados pelo PipeWire como música e com número de série.
// O índice sozinho pode ser reutilizado por outro aplicativo.
async function inputs(call: typeof command) {
  const rows: Input[] = JSON.parse(await call('-f', 'json', 'list', 'sink-inputs'))
  return rows.flatMap(row => {
    const serial = row.properties?.['object.serial']
    if (!serial || row.properties['media.role']?.toLowerCase() !== 'music' ||
        !Number.isSafeInteger(row.index) || !row.volume) return []
    const volume = Object.values(row.volume).map(ch => ch.value)
    if (!volume.length || !volume.every(v => Number.isSafeInteger(v) && v >= 0 && v <= 65536)) return []
    return [{ serial, id: String(row.index), volume, playing: !row.mute && !row.corked }]
  })
}

/** Mantém o balanço dos canais e preserva qualquer ajuste manual feito durante o ditado. */
export async function lowerMusic(call = command) {
  const original = (await inputs(call)).filter(s => s.playing && s.volume.some(v => v > 0))
  const changes = original.map(s => ({ ...s, reduced: s.volume.map(v => Math.round(v / 4)) }))
  const set = (id: string, levels: number[]) => call('set-sink-input-volume', id, ...levels.map(String))
  await Promise.allSettled(changes.map(s => set(s.id, s.reduced)))
  return async () => {
    if (!changes.length) return
    const current = await inputs(call)
    await Promise.all(changes.map(async s => {
      const live = current.find(row => row.id === s.id && row.serial === s.serial)
      if (live && live.volume.length === s.reduced.length &&
          live.volume.every((v, i) => Math.abs(v - s.reduced[i]) <= 1)) await set(s.id, s.volume)
    }))
  }
}

/** A conexão do servidor mantém stdin aberto. Até uma queda do pai gera EOF.
 * O limite protege contra uma aba que esqueceu de fechar a conexão. */
export async function runMusicGuard() {
  let finish!: () => void
  const done = new Promise<void>(resolve => { finish = resolve })
  const timer = setTimeout(finish, 600_000)
  process.once('SIGTERM', finish)
  process.once('SIGINT', finish)
  process.stdin.on('end', finish).on('error', finish).resume()
  try {
    const restore = await lowerMusic()
    await done
    await restore().catch(restore)
  } finally {
    clearTimeout(timer)
    process.stdin.destroy()
  }
}

export function startMusicGuard() {
  const args = isPackaged() ? ['--music-guard']
    : ['--import', 'tsx', join(moduleDirname(import.meta.url), 'music-guard.ts')]
  const child = spawn(process.execPath, args, {
    cwd: isPackaged() ? process.cwd() : moduleDirname(import.meta.url),
    stdio: ['pipe', 'ignore', 'ignore'],
    env: { ...agentEnv(), PKG_EXECPATH: '' },
  })
  child.stdin.on('error', () => {})
  const closed = new Promise<void>(resolve => {
    child.on('error', () => resolve())
    child.on('close', () => resolve())
  })
  return { stop: () => { child.stdin.end() }, closed }
}
