import { agentEnv } from '../agent-env.js'
import { execFile } from 'node:child_process'
import { promises as fsp } from 'node:fs'
import { join } from 'node:path'
import { UserError } from '../user-error.js'

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Grava no `.claude/settings.local.json` do projeto o estado escolhido dos plugins da análise.
 * `managed` (ligados no global): `false` para os de `disabled`; para os demais, remove a chave.
 * `globallyOff.managed` (desligados no global): `true` para os de `globallyOff.enabled`; para os
 * demais, remove a chave. As outras chaves ficam como estão. Um arquivo com JSON inválido não é
 * sobrescrito.
 */
export async function applyPluginOverrides(
  projectPath: string, managed: string[], disabled: string[],
  globallyOff: { managed: string[]; enabled: string[] } = { managed: [], enabled: [] },
): Promise<void> {
  const dir = join(projectPath, '.claude')
  const file = join(dir, 'settings.local.json')
  let data: Record<string, unknown> = {}
  let text: string | null = null
  try { text = await fsp.readFile(file, 'utf8') } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
  if (text !== null && text.trim() !== '') {
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch { parsed = undefined }
    if (!isObject(parsed)) throw new UserError('settings_local_invalid', '.claude/settings.local.json tem JSON inválido; corrija o arquivo antes de aplicar')
    data = parsed
  }
  const plugins: Record<string, unknown> = isObject(data.enabledPlugins) ? { ...data.enabledPlugins } : {}
  const off = new Set(disabled)
  for (const id of managed) {
    if (off.has(id)) plugins[id] = false
    else delete plugins[id]
  }
  const on = new Set(globallyOff.enabled)
  for (const id of globallyOff.managed) {
    if (on.has(id)) plugins[id] = true
    else delete plugins[id]
  }
  if (Object.keys(plugins).length > 0) data.enabledPlugins = plugins
  else delete data.enabledPlugins
  await fsp.mkdir(dir, { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2) + '\n')
  await fsp.rename(tmp, file)
}

const git = (cwd: string, args: string[]): Promise<number> =>
  new Promise((resolve) => {
    execFile('git', args, { cwd, env: agentEnv(), timeout: 10_000 }, (err) => resolve(err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : -1) : 0))
  })

/** O projeto é git e não ignora o `.claude/settings.local.json`? (aí ele entraria num commit) */
export async function settingsLocalNotIgnored(projectPath: string): Promise<boolean> {
  if ((await git(projectPath, ['rev-parse', '--is-inside-work-tree'])) !== 0) return false
  return (await git(projectPath, ['check-ignore', '-q', '.claude/settings.local.json'])) === 1
}
