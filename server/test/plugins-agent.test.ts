import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { askAgent, buildAgentPrompt, AGENT_PROMPT_LIMIT } from '../src/plugins/agent.js'
import type { PluginAnalysis } from '../src/plugins/store.js'
import type { PluginInfo } from '../src/plugins/catalog.js'

const FAKE = fileURLToPath(new URL('./fake-claude-plugins.mjs', import.meta.url))
let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'plugins-agent-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }); delete process.env.FAKE_MODE; delete process.env.FAKE_ARGS_OUT })

const info = (id: string, o: Partial<PluginInfo> = {}): PluginInfo => ({
  id, name: id.split('@')[0], marketplace: id.split('@')[1], builtin: false, enabledInProject: true, description: `Descrição de ${id}`,
  skills: [{ name: 's', description: 'faz s' }], agents: [], commands: [], mcpServers: [], hooks: [], missing: false, ...o,
})
const analysis = (plugins: PluginInfo[]): PluginAnalysis => ({
  analyzedAt: '2026-12-07T12:00:00.000Z', projectSessions: 8, backfill: { done: 1, total: 1 },
  items: plugins.map((p) => ({ plugin: p, usage: null, rule: p.builtin ? 'protected' : 'disable' })),
})
const deps = () => ({ claudeBin: process.execPath, prefixArgs: [FAKE] })

describe('buildAgentPrompt', () => {
  it('resume o projeto e lista só os plugins não protegidos', () => {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { react: '19' }, devDependencies: { vite: '8' } }))
    writeFileSync(join(dir, 'README.md'), '# Loja\nUma loja')
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src', 'a.tsx'), '')
    const p = buildAgentPrompt({ name: 'Loja - Frontend', path: dir }, analysis([info('design-skills@d'), info('cc-plugin-you-should-know@builtin', { builtin: true })]), 'pt-BR')
    expect(p).toContain('Loja - Frontend')
    expect(p).toContain('react')
    expect(p).toContain('Uma loja')
    expect(p).toContain('.tsx')
    expect(p).toContain('### design-skills@d')
    expect(p).not.toContain('### cc-plugin-you-should-know@builtin')
  })
  it('inclui os desligados no global, dizendo que o veredito é ligar ou deixar desligado', () => {
    const a: PluginAnalysis = {
      ...analysis([info('design-skills@d')]),
      items: [
        { plugin: info('design-skills@d'), usage: null, rule: 'disable' },
        { plugin: info('figma@m', { enabledGlobally: false, enabledInProject: false }), usage: null, rule: 'globally_off' },
      ],
    }
    const p = buildAgentPrompt({ name: 'Loja', path: dir }, a, 'pt-BR')
    expect(p).toContain('### figma@m')
    expect(p).toMatch(/figma@m[\s\S]*Disabled globally[^\n]*"keep" = enable it in this project/)
    expect(p).not.toMatch(/design-skills@d\n[^#]*Disabled globally/)
  })
  it('não passa do limite com muitos plugins de descrições longas', () => {
    const many = Array.from({ length: 20 }, (_, i) => info(`p${i}@m`, {
      description: 'x'.repeat(5000), skills: Array.from({ length: 15 }, (_, j) => ({ name: `s${j}`, description: 'y'.repeat(3000) })),
    }))
    const p = buildAgentPrompt({ name: 'P', path: dir }, analysis(many), 'en')
    expect(p.length).toBeLessThanOrEqual(AGENT_PROMPT_LIMIT)
    for (let i = 0; i < 20; i++) expect(p).toContain(`### p${i}@m`)
  })
})

describe('askAgent', () => {
  const prompt = (ids: string[]) => ids.map((id) => `### ${id}`).join('\n')
  it('devolve os vereditos e os tokens; passa os args fixos', async () => {
    process.env.FAKE_ARGS_OUT = join(dir, 'args.json')
    const r = await askAgent(prompt(['design-skills@d', 'grill@m']), ['design-skills@d', 'grill@m'], deps())
    expect(r.verdicts).toEqual([
      { id: 'design-skills@d', verdict: 'disable', reason: 'motivo de design-skills@d' },
      { id: 'grill@m', verdict: 'keep', reason: 'motivo de grill@m' },
    ])
    expect(r.tokens).toBe(1200)
    const { args, cwd } = JSON.parse(readFileSync(join(dir, 'args.json'), 'utf8'))
    for (const a of ['-p', '--model', 'haiku', '--effort', 'low', '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--safe-mode', '--disable-slash-commands', '--no-session-persistence']) {
      expect(args).toContain(a)
    }
    expect(cwd.startsWith(tmpdir())).toBe(true)
  })
  it('plugin faltando, resposta lixo ou tempo estourado → rejeita', async () => {
    process.env.FAKE_MODE = 'missing'
    await expect(askAgent(prompt(['a@m', 'b@m']), ['a@m', 'b@m'], deps())).rejects.toMatchObject({ code: 'agent_failed' })
    process.env.FAKE_MODE = 'garbage'
    await expect(askAgent(prompt(['a@m']), ['a@m'], deps())).rejects.toMatchObject({ code: 'agent_failed' })
    process.env.FAKE_MODE = 'sleep'
    await expect(askAgent(prompt(['a@m']), ['a@m'], { ...deps(), timeoutMs: 300 })).rejects.toMatchObject({ code: 'agent_failed' })
  })
  it('binário inexistente → rejeita com agent_failed', async () => {
    await expect(askAgent('x', ['a@m'], { claudeBin: join(dir, 'nao-existe') })).rejects.toMatchObject({ code: 'agent_failed' })
  })
})
