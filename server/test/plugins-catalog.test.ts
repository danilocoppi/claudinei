import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { listProjectPlugins } from '../src/plugins/catalog.js'

let dir: string
const put = (p: string, text: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text) }

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'plugins-catalog-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function setup() {
  const full = join(dir, 'cache', 'full')
  put(join(full, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'full', description: 'Plugin completo' }))
  put(join(full, 'skills', 'a', 'SKILL.md'), '---\nname: a\ndescription: "Skill A faz coisas"\n---\ncorpo')
  put(join(full, 'agents', 'b.md'), '---\nname: b\ndescription: Agente B\n---\n')
  put(join(full, 'commands', 'c.md'), '# c')
  put(join(full, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { PreToolUse: [], SessionStart: [] } }))
  const settings = join(dir, 'settings.json')
  put(settings, JSON.stringify({ enabledPlugins: {
    'full@m': true, 'off-here@m': true, 'gone@m': true, 'globally-off@m': false, 'cc-plugin-you-should-know@builtin': true,
  } }))
  const list = [
    { id: 'full@m', enabled: true, installPath: full, mcpServers: { x: {} } },
    { id: 'off-here@m', enabled: false, installPath: full },
    { id: 'gone@m', enabled: true, installPath: join(dir, 'nao-existe') },
    { id: 'globally-off@m', enabled: false, installPath: full },
    { id: 'cc-plugin-you-should-know@builtin', enabled: true, installPath: null },
  ]
  const calls: Array<{ args: string[]; cwd: string }> = []
  const run = async (_bin: string, args: string[], cwd: string) => { calls.push({ args, cwd }); return JSON.stringify(list) }
  return { settings, run, calls }
}

describe('listProjectPlugins', () => {
  it('lista os ligados no global com o que cada um traz e o estado no projeto', async () => {
    const { settings, run, calls } = setup()
    const out = await listProjectPlugins('/proj', { claudeBin: 'claude', globalSettingsPath: settings, run })
    expect(calls).toEqual([{ args: ['plugin', 'list', '--json'], cwd: '/proj' }])
    expect(out.map((p) => p.id)).toEqual(['full@m', 'off-here@m', 'gone@m', 'cc-plugin-you-should-know@builtin', 'globally-off@m'])
    const full = out[0]
    expect(full).toMatchObject({
      name: 'full', marketplace: 'm', builtin: false, enabledInProject: true, enabledGlobally: true, description: 'Plugin completo', missing: false,
      skills: [{ name: 'a', description: 'Skill A faz coisas' }], agents: [{ name: 'b', description: 'Agente B' }],
      commands: ['c'], mcpServers: ['x'], hooks: ['PreToolUse', 'SessionStart'],
    })
    expect(out[1].enabledInProject).toBe(false)
    expect(out[2]).toMatchObject({ missing: true, skills: [], agents: [], commands: [], hooks: [] })
    expect(out[3]).toMatchObject({ builtin: true, name: 'cc-plugin-you-should-know', marketplace: 'builtin', missing: false })
  })

  it('os instalados e desligados no global vêm depois, com o conteúdo e o estado no projeto', async () => {
    const { settings, run } = setup()
    const out = await listProjectPlugins('/proj', { claudeBin: 'claude', globalSettingsPath: settings, run })
    const off = out.find((p) => p.id === 'globally-off@m')!
    expect(off).toMatchObject({ enabledGlobally: false, enabledInProject: false, description: 'Plugin completo', commands: ['c'] })
    expect(out.filter((p) => p.id !== 'globally-off@m').every((p) => p.enabledGlobally === true)).toBe(true)
  })

  it('instalado sem chave no global também conta como desligado no global', async () => {
    const { settings } = setup()
    const run = async () => JSON.stringify([
      { id: 'full@m', enabled: true, installPath: null },
      { id: 'zeta@m', enabled: true, installPath: null },
      { id: 'alfa@m', enabled: false, installPath: null },
    ])
    const out = await listProjectPlugins('/proj', { claudeBin: 'claude', globalSettingsPath: settings, run })
    // Os ligados no global primeiro (na ordem do settings); os desligados em ordem alfabética.
    expect(out.map((p) => [p.id, p.enabledGlobally])).toEqual([
      ['full@m', true], ['off-here@m', true], ['gone@m', true], ['cc-plugin-you-should-know@builtin', true],
      ['alfa@m', false], ['zeta@m', false],
    ])
    // Ligado no projeto (settings do projeto) mesmo desligado no global.
    expect(out.find((p) => p.id === 'zeta@m')?.enabledInProject).toBe(true)
  })

  it('falha do plugin list vira erro plugin_list_failed', async () => {
    const { settings } = setup()
    const run = async () => { throw new Error('ENOENT') }
    await expect(listProjectPlugins('/proj', { claudeBin: 'claude', globalSettingsPath: settings, run }))
      .rejects.toMatchObject({ code: 'plugin_list_failed' })
  })

  it('settings global ausente: todos os instalados aparecem como desligados no global', async () => {
    const { run } = setup()
    const out = await listProjectPlugins('/proj', { claudeBin: 'claude', globalSettingsPath: join(dir, 'nada.json'), run })
    expect(out).toHaveLength(5)
    expect(out.every((p) => p.enabledGlobally === false)).toBe(true)
  })
})
