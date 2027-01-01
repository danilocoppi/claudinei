import { agentEnv } from '../agent-env.js'
import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { UserError } from '../user-error.js'
import type { PluginAnalysis } from './store.js'

/**
 * Opinião do agente na análise de plugins: uma chamada avulsa e barata ao `claude -p`, fora
 * da conversa do terminal, que só julga um pacote pronto (o resumo do projeto e os plugins).
 * Sem ferramentas, MCP, plugins, hooks nem CLAUDE.md (`--safe-mode`): a entrada fica em
 * poucos milhares de tokens. Usa o mesmo login dos terminais; nada de chave de API.
 */

export const AGENT_PROMPT_LIMIT = 24_000
export const AGENT_TIMEOUT_MS = 90_000
export const AGENT_ARGS = [
  '-p', '--model', 'haiku', '--effort', 'low', '--output-format', 'json',
  '--tools', '', '--strict-mcp-config', '--safe-mode', '--disable-slash-commands',
  // Avulso de verdade: sem gravar a conversa em ~/.claude/projects (ela iria para a página Uso).
  '--no-session-persistence',
]

export type AgentLang = 'pt-BR' | 'en' | 'es'
export interface AgentVerdict { id: string; verdict: 'keep' | 'disable'; reason: string }

const LANG_NAME: Record<AgentLang, string> = { 'pt-BR': 'Brazilian Portuguese', en: 'English', es: 'Spanish' }
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'target', 'vendor', '.venv', '__pycache__'])
const MANIFESTS = ['pyproject.toml', 'requirements.txt', 'go.mod', 'Cargo.toml', 'pom.xml', 'build.gradle', 'composer.json', 'Gemfile', 'pubspec.yaml']

const cut = (s: string, n: number): string => (s.length > n ? s.slice(0, Math.max(0, n - 1)) + '…' : s)

function readText(path: string): string | null {
  try { return readFileSync(path, 'utf8') } catch { return null }
}

/** Extensões de arquivo até 2 níveis, as 12 mais comuns. */
function extensions(root: string): string {
  const count = new Map<string, number>()
  const walk = (dir: string, depth: number): void => {
    let names: string[]
    try { names = readdirSync(dir) } catch { return }
    for (const n of names) {
      if (n.startsWith('.') && n !== '.github') continue
      const p = join(dir, n)
      let st
      try { st = statSync(p) } catch { continue }
      if (st.isDirectory()) { if (depth < 2 && !SKIP_DIRS.has(n)) walk(p, depth + 1) }
      else { const e = extname(n) || '(sem extensão)'; count.set(e, (count.get(e) ?? 0) + 1) }
    }
  }
  walk(root, 0)
  return [...count].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([e, n]) => `${e}: ${n}`).join(', ')
}

function projectSummary(project: { name: string; group?: string; path: string }, readmeLines: number): string {
  const lines: string[] = [`Name: ${project.name}`]
  if (project.group) lines.push(`Group: ${project.group}`)
  const pkg = readText(join(project.path, 'package.json'))
  if (pkg) {
    try {
      const j = JSON.parse(pkg)
      const deps = [...Object.keys(j.dependencies ?? {}), ...Object.keys(j.devDependencies ?? {})]
      lines.push(`package.json dependencies: ${cut(deps.join(', '), 1500)}`)
    } catch { lines.push('package.json: (invalid)') }
  }
  const found = MANIFESTS.filter((m) => readText(join(project.path, m)) !== null)
  if (found.length) lines.push(`Other manifests: ${found.join(', ')}`)
  lines.push(`File extensions (2 levels): ${extensions(project.path) || '(none)'}`)
  const readme = readText(join(project.path, 'README.md')) ?? readText(join(project.path, 'readme.md'))
  if (readme && readmeLines > 0) lines.push(`README (first ${readmeLines} lines):\n${cut(readme.split(/\r?\n/).slice(0, readmeLines).join('\n'), 4000)}`)
  return lines.join('\n')
}

function pluginsBlock(a: PluginAnalysis, desc: number, withSkillDesc: boolean): string {
  return a.items.filter((i) => i.rule !== 'protected').map(({ plugin: p, usage: u, rule }) => {
    const parts = [`### ${p.id}`, `Description: ${cut(p.description, desc) || '(none)'}`]
    if (p.skills.length) parts.push(`Skills: ${p.skills.map((s) => (withSkillDesc && s.description ? `${s.name} (${cut(s.description, desc)})` : s.name)).join('; ')}`)
    if (p.agents.length) parts.push(`Agents: ${p.agents.map((s) => (withSkillDesc && s.description ? `${s.name} (${cut(s.description, desc)})` : s.name)).join('; ')}`)
    if (p.commands.length) parts.push(`Commands: ${p.commands.join(', ')}`)
    if (p.mcpServers.length) parts.push(`MCP servers: ${p.mcpServers.join(', ')}`)
    if (p.hooks.length) parts.push(`Hooks: ${p.hooks.join(', ')}`)
    if (rule === 'globally_off') {
      // Sem histórico (nunca rodou ligado): o veredito aqui é ligar ou não neste projeto.
      parts.push('Disabled globally (installed, never enabled here, so no usage history): "keep" = enable it in this project, "disable" = leave it off.')
      return parts.join('\n')
    }
    parts.push(`Usage in this project (last 90 days): typed by the user ${u?.userUses ?? 0}x; loaded by the model ${u?.modelUses ?? 0}x in ${u?.modelSessions ?? 0} sessions; rule suggestion: ${rule}`)
    return parts.join('\n')
  }).join('\n\n')
}

/** O pacote que o agente julga; nunca passa de AGENT_PROMPT_LIMIT (corta descrições primeiro). */
export function buildAgentPrompt(project: { name: string; group?: string; path: string }, a: PluginAnalysis, lang: AgentLang): string {
  const head = [
    'You review which Claude Code plugins should stay enabled in ONE project. Every enabled plugin adds its skill/agent list to every session prompt, and unneeded skills get loaded and waste tokens. Disable plugins this project does not need; keep the ones it plausibly uses.',
    `The project has ${a.projectSessions} Claude sessions in the last 90 days. Rule suggestions: keep, sporadic (model loaded it in 1-2 sessions, maybe by mistake), disable (never used), little_history (too few sessions to tell), unmeasurable (acts only through hooks), pending (usage still being indexed). Plugins marked "Disabled globally" are installed but off: say "keep" only if this project clearly benefits from enabling them.`,
    `Answer ONLY with JSON: {"plugins":[{"id":"<plugin id>","verdict":"keep"|"disable","reason":"<one short sentence in ${LANG_NAME[lang]}>"}]} with exactly one entry for every plugin listed below.`,
  ].join('\n\n')
  for (const [desc, withSkillDesc, readme] of [[200, true, 60], [80, true, 20], [60, false, 10], [0, false, 0]] as const) {
    const text = `${head}\n\n## Project\n${projectSummary(project, readme)}\n\n## Plugins\n${pluginsBlock(a, desc, withSkillDesc)}\n`
    if (text.length <= AGENT_PROMPT_LIMIT) return text
  }
  return `${head}\n\n## Plugins\n${pluginsBlock(a, 0, false)}`.slice(0, AGENT_PROMPT_LIMIT)
}

const failed = (msg: string) => new UserError('agent_failed', msg)

/** Extrai o primeiro objeto JSON da resposta (aceita bloco ```json). */
function jsonIn(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)
  const body = fenced ? fenced[1] : text
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) return undefined
  try { return JSON.parse(body.slice(start, end + 1)) } catch { return undefined }
}

export async function askAgent(
  prompt: string,
  expectedIds: string[],
  deps: { claudeBin: string; prefixArgs?: string[]; timeoutMs?: number },
): Promise<{ verdicts: AgentVerdict[]; tokens: number }> {
  const cwd = mkdtempSync(join(tmpdir(), 'claudinei-plugins-'))
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(deps.claudeBin, [...(deps.prefixArgs ?? []), ...AGENT_ARGS], { cwd, env: agentEnv(), stdio: ['pipe', 'pipe', 'ignore'] })
      let out = ''
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(failed('o agente não respondeu a tempo')) }, deps.timeoutMs ?? AGENT_TIMEOUT_MS)
      child.stdout.on('data', (d) => { out += d })
      child.on('error', () => { clearTimeout(timer); reject(failed(`não foi possível rodar \`${deps.claudeBin}\``)) })
      child.on('close', (code) => {
        clearTimeout(timer)
        if (code === 0) resolve(out)
        else reject(failed(`o agente terminou com erro (código ${code})`))
      })
      child.stdin.on('error', () => { /* o processo já saiu; o close decide */ })
      child.stdin.end(prompt)
    })
    let envelope: any
    try { envelope = JSON.parse(stdout) } catch { throw failed('resposta do claude -p ilegível') }
    if (!envelope || envelope.is_error || typeof envelope.result !== 'string') throw failed('o agente devolveu um erro')
    const u = envelope.usage ?? {}
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
    const tokens = n(u.input_tokens) + n(u.output_tokens) + n(u.cache_read_input_tokens) + n(u.cache_creation_input_tokens)
    const parsed = jsonIn(envelope.result) as { plugins?: unknown } | undefined
    if (!parsed || !Array.isArray(parsed.plugins)) throw failed('o agente não devolveu o JSON pedido')
    const byId = new Map<string, AgentVerdict>()
    for (const v of parsed.plugins as any[]) {
      if (v && typeof v.id === 'string' && (v.verdict === 'keep' || v.verdict === 'disable') && typeof v.reason === 'string') {
        byId.set(v.id, { id: v.id, verdict: v.verdict, reason: cut(v.reason.trim(), 300) })
      }
    }
    const missing = expectedIds.filter((id) => !byId.has(id))
    if (missing.length) throw failed(`o agente não opinou sobre: ${missing.join(', ')}`)
    return { verdicts: expectedIds.map((id) => byId.get(id)!), tokens }
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}
