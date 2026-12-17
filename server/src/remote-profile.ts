import { execFileSync } from 'node:child_process'
import { accessSync, constants, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import type { VpsProfile, VpsSetup } from '../../shared/remote.js'
import type { TunnelConfig } from './remote-tunnel.js'

const host = z.string().max(253).regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i)
const key = z.string().regex(/^ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-P][A-Za-z0-9+/]{42}$/)
const schema = z.object({
  host,
  port: z.number().int().min(1).max(65535),
  origin: z.string().max(270).refine(value => {
    try {
      const u = new URL(value)
      return u.protocol === 'https:' && u.origin === value && host.safeParse(u.hostname).success
    } catch { return false }
  }),
  hostKey: key,
}).strict()

export const setupRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('get') }),
  z.object({ action: z.literal('generate') }),
  z.object({ action: z.literal('save'), profile: schema }),
  z.object({ action: z.literal('clear') }),
])

// Only fixed filenames under the instance directory. No caller-supplied paths,
// private keys or SSH options. Never create anything on startup or status.
export function remoteProfile(dbPath: string, userId: number) {
  const dir = resolve(dbPath + '.remote', String(userId))
  const identity = join(dir, 'id_ed25519')
  const file = join(dir, 'profile.json')
  function load(): VpsSetup {
    const result: VpsSetup = {}
    if (existsSync(identity)) {
      result.publicKey = key.parse(readFileSync(identity + '.pub', 'utf8').split(' ').slice(0, 2).join(' '))
      if (existsSync(file)) result.profile = schema.parse(JSON.parse(readFileSync(file, 'utf8')))
    }
    return result
  }
  function store(path: string, contents: string) {
    writeFileSync(path + '.tmp', contents, { mode: 0o600, flag: 'wx' })
    renameSync(path + '.tmp', path)
  }
  function update(request: z.infer<typeof setupRequest>) {
    if (request.action === 'clear') {
      for (const f of [file, file + '.tmp', identity, identity + '.pub', join(dir, 'known_hosts'), join(dir, 'known_hosts.tmp')])
        rmSync(f, { force: true })
      return {}
    }
    if (request.action === 'generate' && !existsSync(identity)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-C', 'claudinei-tunnel', '-N', '', '-f', identity],
        { stdio: 'ignore', timeout: 3000 })
    }
    if (request.action === 'save') {
      if (!load().publicKey) throw Error('missing_key')
      for (const bin of ['/usr/bin/ssh', '/usr/bin/setpriv']) accessSync(bin, constants.X_OK)
      accessSync(identity, constants.R_OK)
      store(file, JSON.stringify(request.profile))
    }
    return load()
  }
  function config(profile: VpsProfile): TunnelConfig {
    const knownHosts = join(dir, 'known_hosts')
    const name = profile.port === 22 ? profile.host : '[' + profile.host + ']:' + profile.port
    store(knownHosts, name + ' ' + profile.hostKey + '\n')
    return { destination: 'claudinei-tunnel@' + profile.host, port: profile.port, key: identity, reversePort: 19105, knownHosts }
  }
  return { load, update, config }
}
