import { agentEnv } from './agent-env.js'
import { execFileSync } from 'node:child_process'
import { accessSync, constants, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import type { SettingsService } from './settings.js'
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

export const setupRequest = z.lazy(() => z.discriminatedUnion('action', [
  z.object({ action: z.literal('get') }),
  z.object({ action: z.literal('check'), origin: schema.shape.origin }),
  z.object({ action: z.literal('generate') }),
  z.object({ action: z.literal('save'), profile: schema }),
  z.object({ action: z.literal('clear') }),
]))

// Only fixed filenames under the instance directory. No caller-supplied paths,
// private keys or SSH options. Never create anything on startup or status.
export function remoteProfile(dbPath: string, userId: number, settings: SettingsService,
  service?: TunnelConfig, origin?: string) {
  const slot = 'remote.vps.' + userId
  const dir = resolve(dbPath + '.remote', String(userId))
  const identity = join(dir, 'id_ed25519')
  const file = join(dir, 'profile.json')
  // A cleared profile must never silently fall back to a service-supplied VPS.
  function fromService() {
    return !!service && settings.get(slot) === undefined && !existsSync(file) && !existsSync(identity)
  }
  function useExternalKey() {
    return fromService() || settings.get(slot + '.key') === 'service' ? service : undefined
  }
  function publicKey(path: string) {
    return key.parse(readFileSync(path + '.pub', 'utf8').trim().split(/\s+/).slice(0, 2).join(' '))
  }
  function load(): VpsSetup {
    const result: VpsSetup = {}
    if (service && fromService()) {
      const hostname = service.destination.split('@')[1]
      const name = service.port === 22 ? hostname : '[' + hostname + ']:' + service.port
      let hostKey = ''
      try {
        const known = execFileSync('/usr/bin/ssh-keygen', ['-F', name, '-f', join(homedir(), '.ssh', 'known_hosts')],
          { env: agentEnv(), encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] })
        hostKey = known.split('\n').map(line => line.split(/\s+/).slice(1, 3).join(' '))
          .find(line => key.safeParse(line).success) ?? ''
      } catch { /* request a verified server key before saving */ }
      result.profile = { host: hostname, port: service.port, origin: origin ?? '', hostKey }
    }
    const external = useExternalKey()
    const path = external ? external.key : identity
    if (external) result.external = true
    if (existsSync(path)) {
      result.publicKey = publicKey(path)
      const raw = settings.get(slot) ?? (existsSync(file) ? readFileSync(file, 'utf8') : '')
      if (raw) result.profile = schema.parse(JSON.parse(raw))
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
      settings.set(slot, '')
      settings.set(slot + '.key', '')
      return {}
    }
    if (request.action === 'generate' && !useExternalKey() && !existsSync(identity)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-C', 'claudinei-tunnel', '-N', '', '-f', identity],
        { env: agentEnv(), stdio: 'ignore', timeout: 3000 })
    }
    if (request.action === 'save') {
      if (!load().publicKey) throw Error('missing_key')
      for (const bin of ['/usr/bin/ssh', '/usr/bin/setpriv']) accessSync(bin, constants.X_OK)
      const external = useExternalKey()
      accessSync(external ? external.key : identity, constants.R_OK)
      settings.set(slot + '.key', external ? 'service' : '')
      settings.set(slot, JSON.stringify(request.profile))
      rmSync(file, { force: true })
    }
    return load()
  }
  function config(profile: VpsProfile): TunnelConfig {
    const external = useExternalKey()
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const knownHosts = join(dir, 'known_hosts')
    const name = profile.port === 22 ? profile.host : '[' + profile.host + ']:' + profile.port
    store(knownHosts, name + ' ' + profile.hostKey + '\n')
    const user = external ? external.destination.split('@')[0] : 'claudinei-tunnel'
    return { destination: user + '@' + profile.host, port: profile.port, key: external ? external.key : identity,
      reversePort: external ? external.reversePort : 19105, knownHosts }
  }
  return { load, update, config, fromService }
}
