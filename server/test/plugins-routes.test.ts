import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, type Db } from '../src/db.js'
import { createProjectsService } from '../src/projects.js'
import { registerPluginRoutes } from '../src/routes/plugins.js'
import { fileURLToPath } from 'node:url'

const FAKE = fileURLToPath(new URL('./fake-claude-plugins.mjs', import.meta.url))

let dir: string, projDir: string, db: Db, app: FastifyInstance, projectId: number
const GLOBAL = { 'design-skills@design-skills': true, 'superpowers@claude-plugins-official': true, 'off@m': false }

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'plugins-routes-'))
  projDir = join(dir, 'proj')
  mkdirSync(projDir)
  const cfg = join(dir, 'claude-config')
  mkdirSync(cfg)
  writeFileSync(join(cfg, 'settings.json'), JSON.stringify({ enabledPlugins: GLOBAL }))
  const plugRoot = join(dir, 'plug')
  mkdirSync(join(plugRoot, 'skills', 's'), { recursive: true })
  writeFileSync(join(plugRoot, 'skills', 's', 'SKILL.md'), '---\nname: s\ndescription: d\n---\n')
  db = openDb(':memory:')
  projectId = createProjectsService(db).create({ name: 'Proj', path: projDir }).id
  app = Fastify()
  registerPluginRoutes(app, {
    db, claudeBin: process.execPath, agentPrefixArgs: [FAKE], agentTimeoutMs: 2000, claudeConfigDir: cfg, now: () => new Date('2026-12-07T12:00:00Z'),
    run: async () => JSON.stringify([
      { id: 'design-skills@design-skills', enabled: true, installPath: plugRoot },
      { id: 'superpowers@claude-plugins-official', enabled: true, installPath: plugRoot },
    ]),
  })
  await app.ready()
})
afterEach(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }) })

const url = (s = '') => `/api/projects/${projectId}/plugin-analysis${s}`
const local = () => join(projDir, '.claude', 'settings.local.json')

describe('rotas da análise de plugins', () => {
  it('GET sem análise devolve null; POST analisa e grava; GET devolve a mesma', async () => {
    expect((await app.inject({ method: 'GET', url: url() })).json()).toMatchObject({ analysis: null })
    const post = await app.inject({ method: 'POST', url: url() })
    expect(post.statusCode).toBe(200)
    const a = post.json()
    expect(a.analyzedAt).toBe('2026-12-07T12:00:00.000Z')
    expect(a.items.map((i: any) => [i.plugin.id, i.rule])).toEqual([
      ['design-skills@design-skills', 'little_history'], ['superpowers@claude-plugins-official', 'little_history'],
    ])
    expect((await app.inject({ method: 'GET', url: url() })).json().analysis.analyzedAt).toBe(a.analyzedAt)
  })

  it('projeto inexistente → 404', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/projects/999/plugin-analysis' })).statusCode).toBe(404)
  })

  it('aplicar cria o settings.local.json com false', async () => {
    await app.inject({ method: 'POST', url: url() })
    const r = await app.inject({ method: 'POST', url: url('/apply'), payload: { disabled: ['design-skills@design-skills'] } })
    expect(r.statusCode).toBe(200)
    expect(JSON.parse(readFileSync(local(), 'utf8'))).toEqual({ enabledPlugins: { 'design-skills@design-skills': false } })
    expect(r.json().appliedAt).toBe('2026-12-07T12:00:00.000Z')
  })

  it('preserva outras chaves e voltar a ligar remove a chave (nunca grava true)', async () => {
    mkdirSync(join(projDir, '.claude'))
    writeFileSync(local(), JSON.stringify({ permissions: { allow: ['x'] }, enabledPlugins: { 'outro@m': false } }))
    await app.inject({ method: 'POST', url: url() })
    await app.inject({ method: 'POST', url: url('/apply'), payload: { disabled: ['design-skills@design-skills'] } })
    expect(JSON.parse(readFileSync(local(), 'utf8'))).toEqual({
      permissions: { allow: ['x'] }, enabledPlugins: { 'outro@m': false, 'design-skills@design-skills': false },
    })
    await app.inject({ method: 'POST', url: url('/apply'), payload: { disabled: [] } })
    expect(JSON.parse(readFileSync(local(), 'utf8'))).toEqual({ permissions: { allow: ['x'] }, enabledPlugins: { 'outro@m': false } })
  })

  it('aplicar não mexe em protegidos nem em plugins fora da análise', async () => {
    const cfg = join(dir, 'claude-config', 'settings.json')
    writeFileSync(cfg, JSON.stringify({ enabledPlugins: { ...GLOBAL, 'cc-plugin-you-should-know@builtin': true } }))
    mkdirSync(join(projDir, '.claude'))
    writeFileSync(local(), JSON.stringify({ enabledPlugins: { 'cc-plugin-you-should-know@builtin': false, 'novo@m': false } }))
    await app.inject({ method: 'POST', url: url() })
    // um plugin ligado no global depois da análise
    writeFileSync(cfg, JSON.stringify({ enabledPlugins: { ...GLOBAL, 'cc-plugin-you-should-know@builtin': true, 'novo@m': true } }))
    const r = await app.inject({ method: 'POST', url: url('/apply'), payload: { disabled: [] } })
    expect(r.statusCode).toBe(200)
    expect(JSON.parse(readFileSync(local(), 'utf8'))).toEqual({ enabledPlugins: { 'cc-plugin-you-should-know@builtin': false, 'novo@m': false } })
    expect((await app.inject({ method: 'POST', url: url('/apply'), payload: { disabled: ['cc-plugin-you-should-know@builtin'] } })).statusCode).toBe(400)
  })

  it('enabledPlugins vazio some do arquivo', async () => {
    await app.inject({ method: 'POST', url: url() })
    await app.inject({ method: 'POST', url: url('/apply'), payload: { disabled: ['design-skills@design-skills'] } })
    await app.inject({ method: 'POST', url: url('/apply'), payload: { disabled: [] } })
    expect(JSON.parse(readFileSync(local(), 'utf8'))).toEqual({})
  })

  it('JSON inválido no arquivo → 409 e conteúdo intacto', async () => {
    mkdirSync(join(projDir, '.claude'))
    writeFileSync(local(), '{quebrado')
    await app.inject({ method: 'POST', url: url() })
    const r = await app.inject({ method: 'POST', url: url('/apply'), payload: { disabled: ['design-skills@design-skills'] } })
    expect(r.statusCode).toBe(409)
    expect(r.json().code).toBe('settings_local_invalid')
    expect(readFileSync(local(), 'utf8')).toBe('{quebrado')
  })

  it('id que não está ligado no global → 400', async () => {
    await app.inject({ method: 'POST', url: url() })
    for (const disabled of [['off@m'], ['nada@x'], 'x']) {
      expect((await app.inject({ method: 'POST', url: url('/apply'), payload: { disabled } })).statusCode).toBe(400)
    }
    expect(existsSync(local())).toBe(false)
  })

  it('aviso de gitignore só em repositório git que não ignora o arquivo', async () => {
    // Isola o git da máquina: o gitignore global do usuário pode já ignorar o arquivo.
    const saved = { g: process.env.GIT_CONFIG_GLOBAL, x: process.env.XDG_CONFIG_HOME }
    process.env.GIT_CONFIG_GLOBAL = join(dir, 'gitconfig-vazio')
    process.env.XDG_CONFIG_HOME = join(dir, 'xdg-vazio')
    try {
    await app.inject({ method: 'POST', url: url() })
    let r = await app.inject({ method: 'POST', url: url('/apply'), payload: { disabled: [] } })
    expect(r.json().gitignoreWarning).toBe(false) // não é repositório git
    execFileSync('git', ['init', '-q'], { cwd: projDir })
    r = await app.inject({ method: 'POST', url: url('/apply'), payload: { disabled: [] } })
    expect(r.json().gitignoreWarning).toBe(true)
    writeFileSync(join(projDir, '.gitignore'), '.claude/settings.local.json\n')
    r = await app.inject({ method: 'POST', url: url('/apply'), payload: { disabled: [] } })
    expect(r.json().gitignoreWarning).toBe(false)
    } finally {
      if (saved.g === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = saved.g
      if (saved.x === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = saved.x
    }
  })
})

describe('opinião do agente', () => {
  afterEach(() => { delete process.env.FAKE_MODE })

  it('sem análise → 409 analysis_missing', async () => {
    const r = await app.inject({ method: 'POST', url: url('/agent'), payload: { lang: 'pt-BR' } })
    expect(r.statusCode).toBe(409)
    expect(r.json().code).toBe('analysis_missing')
  })

  it('grava o veredito por plugin, a hora e os tokens', async () => {
    await app.inject({ method: 'POST', url: url() })
    const r = await app.inject({ method: 'POST', url: url('/agent'), payload: { lang: 'pt-BR' } })
    expect(r.statusCode).toBe(200)
    const a = r.json()
    expect(a.agentAskedAt).toBe('2026-12-07T12:00:00.000Z')
    expect(a.agentTokens).toBe(1200)
    expect(a.items.map((i: any) => i.agent)).toEqual([
      { verdict: 'disable', reason: 'motivo de design-skills@design-skills' },
      { verdict: 'keep', reason: 'motivo de superpowers@claude-plugins-official' },
    ])
    expect((await app.inject({ method: 'GET', url: url() })).json().analysis.agentTokens).toBe(1200)
  })

  it('resposta ruim → 502 agent_failed e nada gravado', async () => {
    await app.inject({ method: 'POST', url: url() })
    process.env.FAKE_MODE = 'garbage'
    const r = await app.inject({ method: 'POST', url: url('/agent'), payload: { lang: 'pt-BR' } })
    expect(r.statusCode).toBe(502)
    expect(r.json().code).toBe('agent_failed')
    expect((await app.inject({ method: 'GET', url: url() })).json().analysis.agentAskedAt).toBeUndefined()
  })

  it('segunda chamada simultânea → 409 agent_busy', async () => {
    await app.inject({ method: 'POST', url: url() })
    process.env.FAKE_MODE = 'sleep'
    const first = app.inject({ method: 'POST', url: url('/agent'), payload: { lang: 'pt-BR' } })
    await new Promise((r) => setTimeout(r, 100))
    const second = await app.inject({ method: 'POST', url: url('/agent'), payload: { lang: 'pt-BR' } })
    expect(second.statusCode).toBe(409)
    expect(second.json().code).toBe('agent_busy')
    expect((await first).statusCode).toBe(502) // estourou o tempo-limite de 2 s do teste
  })

  it('lang inválido → 400', async () => {
    await app.inject({ method: 'POST', url: url() })
    expect((await app.inject({ method: 'POST', url: url('/agent'), payload: { lang: 'fr' } })).statusCode).toBe(400)
  })
})

describe('ligar neste projeto os desligados no global', () => {
  beforeEach(async () => {
    await app.close()
    const plugRoot = join(dir, 'plug')
    app = Fastify()
    registerPluginRoutes(app, {
      db, claudeBin: process.execPath, agentPrefixArgs: [FAKE], agentTimeoutMs: 2000, claudeConfigDir: join(dir, 'claude-config'), now: () => new Date('2026-12-07T12:00:00Z'),
      run: async () => JSON.stringify([
        { id: 'design-skills@design-skills', enabled: true, installPath: plugRoot },
        { id: 'superpowers@claude-plugins-official', enabled: true, installPath: plugRoot },
        { id: 'off@m', enabled: false, installPath: plugRoot },
        { id: 'semchave@m', enabled: false, installPath: plugRoot },
      ]),
    })
    await app.ready()
  })

  it('a análise lista os instalados e desligados no global com o rótulo próprio', async () => {
    const a = (await app.inject({ method: 'POST', url: url() })).json()
    expect(a.items.map((i: any) => [i.plugin.id, i.rule, i.plugin.enabledGlobally])).toEqual([
      ['design-skills@design-skills', 'little_history', true],
      ['superpowers@claude-plugins-official', 'little_history', true],
      ['off@m', 'globally_off', false],
      ['semchave@m', 'globally_off', false],
    ])
  })

  it('Aplicar grava true para os ligados e remove a chave quando desligados de novo', async () => {
    await app.inject({ method: 'POST', url: url() })
    let r = await app.inject({ method: 'POST', url: url('/apply'), payload: { disabled: ['design-skills@design-skills'], enabled: ['off@m'] } })
    expect(r.statusCode).toBe(200)
    expect(r.json()).toMatchObject({ applied: ['design-skills@design-skills'], appliedEnabled: ['off@m'] })
    expect(JSON.parse(readFileSync(local(), 'utf8'))).toEqual({ enabledPlugins: { 'design-skills@design-skills': false, 'off@m': true } })
    r = await app.inject({ method: 'POST', url: url('/apply'), payload: { disabled: [], enabled: [] } })
    expect(r.statusCode).toBe(200)
    expect(JSON.parse(readFileSync(local(), 'utf8'))).toEqual({})
  })

  it('sem `enabled` no corpo (cliente antigo), as chaves dos desligados no global ficam como estão', async () => {
    mkdirSync(join(projDir, '.claude'))
    writeFileSync(local(), JSON.stringify({ enabledPlugins: { 'off@m': true } }))
    await app.inject({ method: 'POST', url: url() })
    expect((await app.inject({ method: 'POST', url: url('/apply'), payload: { disabled: ['design-skills@design-skills'] } })).statusCode).toBe(200)
    expect(JSON.parse(readFileSync(local(), 'utf8'))).toEqual({ enabledPlugins: { 'off@m': true, 'design-skills@design-skills': false } })
  })

  it('enabled só aceita os desligados no global desta análise; disabled não aceita eles', async () => {
    await app.inject({ method: 'POST', url: url() })
    for (const payload of [
      { disabled: [], enabled: ['design-skills@design-skills'] },
      { disabled: [], enabled: ['nada@x'] },
      { disabled: [], enabled: 'off@m' },
      { disabled: ['off@m'] },
    ]) {
      expect((await app.inject({ method: 'POST', url: url('/apply'), payload })).statusCode).toBe(400)
    }
    expect(existsSync(local())).toBe(false)
  })

  it('ligado no global depois da análise: não é mais mexido por aqui', async () => {
    await app.inject({ method: 'POST', url: url() })
    writeFileSync(join(dir, 'claude-config', 'settings.json'), JSON.stringify({ enabledPlugins: { ...GLOBAL, 'off@m': true } }))
    expect((await app.inject({ method: 'POST', url: url('/apply'), payload: { disabled: [], enabled: ['off@m'] } })).statusCode).toBe(400)
  })

  it('a opinião do agente inclui os desligados no global', async () => {
    await app.inject({ method: 'POST', url: url() })
    const a = (await app.inject({ method: 'POST', url: url('/agent'), payload: { lang: 'pt-BR' } })).json()
    expect(a.items.find((i: any) => i.plugin.id === 'off@m').agent).toEqual({ verdict: 'keep', reason: 'motivo de off@m' })
  })
})
