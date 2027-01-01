import { agentEnv } from '../agent-env.js'
import { execFile } from 'node:child_process'
import { promises as fsp } from 'node:fs'
import { join } from 'node:path'
import { UserError } from '../user-error.js'

/**
 * Catálogo dos plugins do Claude Code ligados no global, e depois dos instalados e desligados no
 * global (que podem ser ligados só num projeto), com o que cada um traz e o estado
 * efetivo num projeto. O estado vem do próprio `claude plugin list --json` rodado na pasta do
 * projeto (ele já aplica a precedência user < project < local); o conteúdo, dos manifestos na
 * pasta de instalação. Só lê: nunca muda configuração.
 */

export interface PluginInfo {
  id: string // nome@marketplace
  name: string
  marketplace: string
  builtin: boolean
  enabledInProject: boolean
  /** false = instalado e desligado no global (só pode ser ligado por projeto). Ausente (análise antiga) = ligado no global. */
  enabledGlobally?: boolean
  description: string
  skills: Array<{ name: string; description: string }>
  agents: Array<{ name: string; description: string }>
  commands: string[]
  mcpServers: string[]
  hooks: string[] // eventos
  missing: boolean // ligado, mas a pasta de instalação sumiu
}

export type RunFn = (bin: string, args: string[], cwd: string) => Promise<string>

export interface CatalogDeps {
  claudeBin: string
  /** `~/.claude/settings.json` (ou o do CLAUDE_CONFIG_DIR). */
  globalSettingsPath: string
  run?: RunFn
}

const defaultRun: RunFn = (bin, args, cwd) =>
  new Promise((resolve, reject) => {
    execFile(bin, args, { cwd, env: agentEnv(), timeout: 20_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout)))
  })

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

async function readJson(path: string): Promise<unknown> {
  try { return JSON.parse(await fsp.readFile(path, 'utf8')) } catch { return undefined }
}

async function exists(path: string): Promise<boolean> {
  try { await fsp.access(path); return true } catch { return false }
}

async function list(dir: string): Promise<string[]> {
  try { return (await fsp.readdir(dir)).sort() } catch { return [] }
}

/** Frontmatter `---` simples: `chave: valor`, com aspas opcionais. Sem dependência de YAML. */
function frontmatter(text: string): Record<string, string> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  const out: Record<string, string> = {}
  if (!m) return out
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(line)
    if (!kv) continue
    let v = kv[2].trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
    out[kv[1]] = v
  }
  return out
}

async function described(path: string, fallback: string): Promise<{ name: string; description: string }> {
  let text = ''
  try { text = await fsp.readFile(path, 'utf8') } catch { /* sem arquivo: só o nome */ }
  const fm = frontmatter(text)
  return { name: fm.name || fallback, description: fm.description || '' }
}

async function hookEvents(root: string, manifest: Record<string, unknown>): Promise<string[]> {
  const fromFile = await readJson(join(root, 'hooks', 'hooks.json'))
  const block = isObject(fromFile) && isObject(fromFile.hooks) ? fromFile.hooks : isObject(manifest.hooks) ? manifest.hooks : {}
  return Object.keys(block).sort()
}

function splitId(id: string): { name: string; marketplace: string } {
  const at = id.lastIndexOf('@')
  return at > 0 ? { name: id.slice(0, at), marketplace: id.slice(at + 1) } : { name: id, marketplace: '' }
}

export async function listProjectPlugins(projectPath: string, deps: CatalogDeps): Promise<PluginInfo[]> {
  const settings = await readJson(deps.globalSettingsPath)
  const enabled = isObject(settings) && isObject(settings.enabledPlugins) ? settings.enabledPlugins : {}
  const globalIds = Object.keys(enabled).filter((id) => enabled[id] === true)

  let raw: string
  try {
    raw = await (deps.run ?? defaultRun)(deps.claudeBin, ['plugin', 'list', '--json'], projectPath)
  } catch {
    throw new UserError('plugin_list_failed', 'não foi possível listar os plugins do Claude Code (`claude plugin list`)')
  }
  let listed: unknown
  try { listed = JSON.parse(raw) } catch { listed = undefined }
  if (!Array.isArray(listed)) throw new UserError('plugin_list_failed', 'resposta inesperada de `claude plugin list --json`')
  const byId = new Map<string, Record<string, unknown>>()
  for (const p of listed) if (isObject(p) && typeof p.id === 'string') byId.set(p.id, p)

  // Os instalados que o global não liga (chave false ou ausente), em ordem alfabética.
  const offIds = [...byId.keys()].filter((id) => !globalIds.includes(id)).sort()

  const out: PluginInfo[] = []
  for (const id of [...globalIds, ...offIds]) {
    const { name, marketplace } = splitId(id)
    const entry = byId.get(id)
    const builtin = marketplace === 'builtin'
    const info: PluginInfo = {
      id, name, marketplace, builtin,
      enabledInProject: entry ? entry.enabled === true : false,
      enabledGlobally: globalIds.includes(id),
      description: '', skills: [], agents: [], commands: [],
      mcpServers: entry && isObject(entry.mcpServers) ? Object.keys(entry.mcpServers).sort() : [],
      hooks: [], missing: false,
    }
    const root = entry && typeof entry.installPath === 'string' ? entry.installPath : null
    if (!builtin) {
      if (!root || !(await exists(root))) {
        info.missing = true
      } else {
        const manifest = await readJson(join(root, '.claude-plugin', 'plugin.json'))
        const m = isObject(manifest) ? manifest : {}
        if (typeof m.description === 'string') info.description = m.description
        for (const s of await list(join(root, 'skills'))) info.skills.push(await described(join(root, 'skills', s, 'SKILL.md'), s))
        for (const a of await list(join(root, 'agents'))) if (a.endsWith('.md')) info.agents.push(await described(join(root, 'agents', a), a.slice(0, -3)))
        for (const c of await list(join(root, 'commands'))) if (c.endsWith('.md')) info.commands.push(c.slice(0, -3))
        info.hooks = await hookEvents(root, m)
        if (info.mcpServers.length === 0) {
          const mcp = await readJson(join(root, '.mcp.json'))
          const servers = isObject(mcp) && isObject(mcp.mcpServers) ? mcp.mcpServers : isObject(m.mcpServers) ? m.mcpServers : {}
          info.mcpServers = Object.keys(servers).sort()
        }
      }
    }
    out.push(info)
  }
  return out
}
