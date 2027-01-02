import { fakeProbes } from './fake-probes.js'
import { denyLimits } from './denied-limits.js'
import { DICTATION_NOTE } from '../../shared/speech.js'
import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, chmod, link } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Fastify from 'fastify'
import { beforeEach, afterEach, it, expect } from 'vitest'
import { openDb, type Db } from '../src/db.js'
import { git } from '../src/checkpoint/git.js'
import { createProjectsService } from '../src/projects.js'
import { CodexSession } from '../src/engine/codex/codex-session.js'
import { getEngine } from '../src/engine/index.js'
import type { EngineSession, EngineSessionOptions } from '../src/engine/index.js'
import { createTerminalManager } from '../src/terminal/manager.js'
import { laneTime } from '../../shared/race.js'
import { raceBase } from '../src/race/git.js'
import { createRaces } from '../src/race/service.js'
import { registerRaces } from '../src/routes/races.js'
import { raceStore } from '../src/race/store.js'
import type { Race } from '../../shared/race.js'

fakeProbes('models')

class Participant extends EventEmitter {
  status = 'starting'
  prompt = ''
  backgroundTasks: object[] = []
  constructor(readonly opts: EngineSessionOptions) {
    super()
  }
  start() {
    this.status = 'idle'
  }
  send(prompt: string) {
    this.prompt = prompt
    this.status = 'working'
    this.emit('event', { kind: 'stream', text: 'progresso' })
  }
  finish(error = false) {
    this.emit('event', {
      kind: 'result',
      resultText: error ? 'Falhou' : 'Resolvido',
      isError: error,
      costUsd: 0.08,
      tokens: { input: 100, cachedInput: 20, output: 12, total: 112, reasoning: 0 },
    })
    this.status = 'needs_attention'
    this.emit('status', this.status)
  }
  async interrupt() {}
  async stop() {
    this.status = 'stopped'
  }
}
let db: Db, root: string, repo: string, projectId: number
let service: ReturnType<typeof createRaces>, lanes: Participant[]
const choices = [
  { engine: 'claude', model: 'opus', effort: 'high' },
  { engine: 'claude', model: 'opus', effort: 'low' },
]
const start = async () =>
  service.start({ projectId, ...(await raceBase(repo)), lanes: choices, prompt: 'Realize a tarefa' })
const ready = (r: Race) =>
  expect.poll(() => service.get(r.id).status, { interval: 25, timeout: 4500 }).toBe('ready')
const launched = () => expect.poll(() => lanes.length).toBe(2)
const makeSession = (_id: string, opts: EngineSessionOptions) => {
  const p = new Participant(opts)
  lanes.push(p)
  return p as unknown as EngineSession
}
beforeEach(async () => {
  db = openDb(':memory:')
  root = await mkdtemp(join(tmpdir(), 'test-race-'))
  repo = join(root, 'repo')
  await mkdir(repo)
  await git(repo, ['init', '-q'])
  await writeFile(join(repo, 'base.txt'), 'base\n')
  await writeFile(join(repo, 'outro.txt'), 'antes\n')
  await git(repo, ['add', '.'])
  await git(repo, ['-c', 'commit.gpgsign=false', 'commit', '-qm', 'inicial'])
  projectId = createProjectsService(db).create({ name: 'Origem', path: repo }).id
  lanes = []
  service = createRaces({ db, makeSession })
})
afterEach(async () => {
  await service.close()
  db.close()
  await rm(root, { recursive: true, force: true })
})
it('inicia os dois antes do primeiro resultado e aplica apenas o diff escolhido, sem mudar HEAD ou stage', async () => {
  const initial = await raceBase(repo)
  await writeFile(join(repo, 'outro.txt'), 'trabalho local\n')
  const r = await start()
  await launched()
  expect(lanes.map((l) => l.prompt)).toEqual(['Realize a tarefa', 'Realize a tarefa'])
  expect(lanes.map((l) => l.opts.effort).sort()).toEqual(['high', 'low'])
  expect(lanes.every((l) => l.opts.model === 'opus')).toBe(true)
  expect(new Set(lanes.map((l) => l.opts.projectPath)).size).toBe(2)
  expect(service.get(r.id).lanes.map((l) => l.text)).toEqual(['progresso', 'progresso'])
  const [a, b] = r.lanes.map((l) => l.path)
  expect(await readFile(join(a, 'outro.txt'), 'utf8')).toBe('antes\n')
  await writeFile(join(a, 'base.txt'), 'vencedora\n')
  await git(a, ['-c', 'commit.gpgsign=false', 'commit', '-qam', 'solução'])
  await writeFile(join(a, 'novo.txt'), 'novo')
  await writeFile(join(b, 'base.txt'), 'outra')
  lanes.forEach((l) => l.finish())
  await ready(r)
  expect(r.lanes[0]).toMatchObject({ status: 'completed', tokens: 92, files: 2, added: 2, removed: 1 })
  expect(await readFile(join(repo, 'base.txt'), 'utf8')).toBe('base\n')
  const { digest, diff } = await service.preview(r.id, 0)
  expect(diff).toContain('+vencedora')
  await expect(service.choose(r.id, 0, 'errado')).rejects.toThrow()
  const applied = await service.choose(r.id, 0, digest)
  expect(applied.cleanupError).toBeUndefined()
  expect(applied).toMatchObject({ status: 'applied', winner: 0 })
  expect(await readFile(join(repo, 'base.txt'), 'utf8')).toBe('vencedora\n')
  expect(await readFile(join(repo, 'novo.txt'), 'utf8')).toBe('novo')
  expect(await readFile(join(repo, 'outro.txt'), 'utf8')).toBe('trabalho local\n')
  expect(await raceBase(repo)).toEqual(initial)
  expect((await git(repo, ['diff', '--cached'])).stdout.length).toBe(0)
  expect([a, b].some(existsSync)).toBe(false)
  await expect(service.choose(r.id, 1, r.lanes[1].digest)).rejects.toThrow()
  expect(createRaces({ db, makeSession }).get(r.id).winner).toBe(0)
})
it('bloqueia alterações na origem ou na cópia após revisão, sem apagar o trabalho', async () => {
  const r = await start()
  await launched()
  const a = r.lanes[0].path
  await writeFile(join(a, 'base.txt'), 'teste')
  lanes.forEach((l) => l.finish())
  await ready(r)
  const { digest } = await service.preview(r.id, 0)
  await writeFile(join(repo, 'base.txt'), 'edição local')
  await expect(service.choose(r.id, 0, digest)).rejects.toThrow()
  expect(await readFile(join(repo, 'base.txt'), 'utf8')).toBe('edição local')
  await rm(join(repo, 'base.txt'))
  await expect(service.choose(r.id, 0, digest)).rejects.toThrow(/alterações locais/)
  expect(existsSync(join(repo, 'base.txt'))).toBe(false)
  await git(repo, ['add', '-A'])
  await writeFile(join(repo, 'base.txt'), 'base\n')
  await expect(service.choose(r.id, 0, digest)).rejects.toThrow(/alterações locais/)
  await writeFile(join(a, 'base.txt'), 'outra')
  await expect(service.choose(r.id, 0, digest)).rejects.toThrow(/mudou/)
  expect(service.get(r.id).status).toBe('ready')
  expect(existsSync(a)).toBe(true)
  const discarded = await service.discard(r.id)
  expect(discarded.status).toBe('discarded')
  await expect(service.discard(r.id)).rejects.toThrow()
  expect(existsSync(a)).toBe(false)
})
it('parar um agente preserva o outro e uma tarefa em segundo plano adia a conclusão', async () => {
  const r = await start()
  await launched()
  const [a, b] = r.lanes.map((l) => lanes.find((p) => p.opts.projectPath === l.path)!)
  service.stop(r.id, 0)
  b.backgroundTasks = [{ id: '1' }]
  b.finish()
  await new Promise((resolve) => setTimeout(resolve, 470))
  expect(a.status).toBe('stopped')
  expect(r.status).toBe('running')
  b.backgroundTasks = []
  b.emit('status', b.status)
  await ready(r)
  expect(r.lanes.map((l) => l.status)).toEqual(['stopped', 'completed'])
  await expect(service.choose(r.id, 0, undefined)).rejects.toThrow()
  expect((await service.choose(r.id, 1, r.lanes[1].digest)).winner).toBe(1)
})
it('valida o modelo, esforço e número de participantes antes de criar pastas', async () => {
  const input = { projectId, ...(await raceBase(repo)), prompt: 'tarefa' }
  for (const entries of [
    choices.slice(0, 1),
    Array(5).fill(choices[0]),
    [choices[0], { ...choices[1], model: 'inválido' }],
    [choices[0], { ...choices[1], effort: 'ultracode' }],
    [choices[0], { engine: 'kimi', model: '', effort: 'high' }],
    [choices[0], { engine: 'codex', model: 'gpt-5.6-luna', effort: 'persistent' }],
  ]) {
    await expect(service.start({ ...input, lanes: entries })).rejects.toThrow()
  }
  expect(service.list()).toEqual([])
  expect(lanes).toHaveLength(0)
})
it('não duplica uma corrida e preserva as pastas depois de parar todos', async () => {
  const r = await start()
  await launched()
  await expect(start()).rejects.toThrow()
  await expect(service.discard(r.id)).rejects.toThrow()
  await service.close()
  const saved = raceStore(db).get(r.id)!
  expect(saved.status).toBe('ready')
  expect(saved.lanes.every((l) => l.status === 'stopped' && existsSync(l.path))).toBe(true)
})
it('recupera uma aplicação interrompida sem repetir o patch', async () => {
  const r = await start()
  service.stop(r.id)
  await ready(r)
  raceStore(db).save({ ...r, status: 'applying' })
  expect(raceStore(db).get(r.id)?.status).toBe('uncertain')
})
function withClaude() {
  const fake = fileURLToPath(new URL('./fake-claude.mjs', import.meta.url))
  service = createRaces({
    db,
    makeSession: (engine, opts) =>
      getEngine(engine).createSession({ ...opts, bin: process.execPath, extraArgsOverride: [fake] }),
  })
}
function terminal(id: string, mode: string, status = 'idle', engine = 'claude', pid = projectId) {
  db.prepare(`INSERT INTO sessions (local_id, project_id, engine, permission_mode, status)
    VALUES (?, ?, ?, ?, ?)`).run(id, pid, engine, mode, status)
}
it('WebFetch passa nas duas cópias com o mesmo modo livre do terminal, inclusive sem sessão anterior', async () => {
  withClaude()
  terminal('outro-motor', 'plan', 'idle', 'codex')
  const other = createProjectsService(db).create({ name: 'Outro', path: root }).id
  terminal('outro-projeto', 'default', 'idle', 'claude', other)
  for (const hasSession of [false, true]) {
    if (hasSession) terminal('origem', 'bypassPermissions')
    const r = await service.start({ projectId, ...(await raceBase(repo)), prompt: 'pede-webfetch', lanes: choices })
    await ready(r)
    for (const lane of service.get(r.id).lanes) {
      expect(lane).toMatchObject({ permissionMode: 'bypassPermissions', status: 'completed', text: 'eco: permitido WebFetch -' })
      expect(lane.permission).toBeUndefined()
    }
    await service.discard(r.id)
  }
})
it('prioriza a sessão ativa e respeita o modo restrito mesmo se o cliente enviar outro', async () => {
  terminal('ativa', 'acceptEdits', 'working')
  terminal('inativa', 'bypassPermissions', 'stopped')
  withClaude()
  const r = await service.start({ projectId, ...(await raceBase(repo)), prompt: 'pede-webfetch',
    lanes: choices.map(c => ({ ...c, permissionMode: 'bypassPermissions' })) })
  await expect.poll(() => r.lanes.every(l => l.permission?.tool === 'WebFetch')).toBe(true)
  for (const [i, lane] of r.lanes.entries()) {
    expect(lane.permissionMode).toBe('acceptEdits')
    service.answer(r.id, i, { requestId: lane.permission!.requestId, decision: i ? 'deny' : 'once' })
  }
  await ready(r)
  expect(r.lanes[0].text).toContain('permitido WebFetch')
  expect(r.lanes[1].text).toContain('negado')
})
it('recupera a última permissão salva e mantém a política do Codex no projeto original', async () => {
  terminal('anterior', 'bypassPermissions', 'dead')
  terminal('recente', 'plan', 'stopped')
  const r = await service.start({ projectId, ...(await raceBase(repo)), prompt: 'teste',
    lanes: [choices[0], { engine: 'codex', model: '', effort: 'auto' }] })
  await launched()
  const [claude, codex] = r.lanes.map(l => lanes.find(p => p.opts.projectPath === l.path)!)
  expect(claude.opts.permissionMode).toBe('plan')
  expect(codex.opts.permissionMode).toBeUndefined()
  expect(codex.opts.sandboxSource).toBe(repo)
})
it('continua exibindo perguntas reais mesmo em modo livre', async () => {
  withClaude()
  const r = await service.start({ projectId, ...(await raceBase(repo)), prompt: 'faz-pergunta', lanes: choices })
  await expect.poll(() => r.lanes.every((l) => !!l.question)).toBe(true)
  const q = r.lanes[0].question!
  const answers = Object.fromEntries(q.questions.map((v) => [v.question, 'ok']))
  expect(() => service.answer(r.id, 0, { requestId: 'antigo', answers })).toThrow()
  service.answer(r.id, 0, { requestId: q.toolUseId, answers })
  service.stop(r.id, 1)
  await ready(r)
  expect(r.lanes[0].status).toBe('completed')
  expect(r.lanes[1].status).toBe('stopped')
})
it('protege todas as rotas pelo perfil de administrador', async () => {
  const app = Fastify()
  app.addHook('onRequest', async (req) => {
    req.authUser = { kind: 'user', id: 1, username: 'u', isAdmin: false, projectIds: [projectId] }
  })
  registerRaces(app, { db, makeSession })
  try {
    expect((await app.inject({ method: 'DELETE', url: '/api/races/id?stop=true' })).statusCode).toBe(403)
    for (const url of [
      '/api/races',
      '/api/races/id',
      '/api/races/id/lanes/0/diff',
      '/api/races/id/report',
      '/api/races/id/comparison',
      '/api/races/id/validation',
      '/api/races/prepare/1',
      '/api/races/id/lanes/0/archive',
      '/api/races/id/lanes/0/messages',
    ]) {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(403)
    }
    for (const url of [
      '/api/races',
      '/api/races/id/stop',
      '/api/races/id/validate',
      '/api/races/id/validation/cancel',
      '/api/races/id/discard',
      '/api/races/id/lanes/0/choose',
      '/api/races/id/lanes/0/answer',
      '/api/races/id/lanes/0/refresh',
      '/api/races/id/lanes/0/interact',
      '/api/races/id/lanes/0/terminal',
      '/api/races/id/lanes/0/close-terminal',
    ]) {
      expect((await app.inject({ method: 'POST', url })).statusCode).toBe(403)
    }
  } finally {
    await app.close()
  }
})

it('repassa esforços independentes ao protocolo do Codex inclusive ao repetir o mesmo modelo', async () => {
  await denyLimits()
  const fake = fileURLToPath(new URL('./fake-codex.mjs', import.meta.url))
  const app = Fastify()
  const races = registerRaces(app, {
    db,
    makeSession: (_, opts) =>
      new CodexSession({ ...opts, binOverride: process.execPath, extraArgsOverride: [fake] }),
  })
  const model = 'gpt-6.3-astra'
  const entries = ['low', 'persistent'].map((effort) => ({ engine: 'codex', model, effort }))
  try {
    const created = await app.inject({
      method: 'POST',
      url: '/api/races',
      payload: { projectId, ...(await raceBase(repo)), prompt: '__options__', lanes: entries },
    })
    expect(created.statusCode).toBe(201)
    const id = created.json().id
    await expect.poll(() => races.get(id).status, { timeout: 5000 }).toBe('ready')
    const result = (await app.inject({ method: 'GET', url: '/api/races/' + id })).json() as Race
    expect(result.lanes.map((l) => l.status)).toEqual(['completed', 'completed'])
    expect(result.lanes.map((l) => JSON.parse(l.text))).toEqual(
      entries.map(({ model, effort }) => ({ model, effort })),
    )
    const follow = await app.inject({ method: 'POST', url: '/api/races/' + id + '/lanes/1/interact',
      payload: { mode: 'resume', prompt: '__options__' } })
    expect(follow.statusCode).toBe(200)
    await expect.poll(() => races.get(id).status, { timeout: 5000 }).toBe('ready')
    expect(races.get(id).lanes[1]).toMatchObject({ status: 'completed', sessionId: result.lanes[1].sessionId })
    expect(JSON.parse(races.get(id).lanes[1].text)).toEqual({ model, effort: 'persistent' })
    const messages = await app.inject({ method: 'GET', url: '/api/races/' + id + '/lanes/1/messages' })
    expect(messages.json()).toEqual([{ turn: -1, text: result.lanes[1].text }])
    expect((await app.inject({ method: 'POST', url: '/api/races/' + id + '/discard' })).statusCode).toBe(200)
    expect(result.lanes.some((l) => existsSync(l.path))).toBe(false)
  } finally {
    await app.close()
  }
})

it('preserva arquivos novos conflitantes e o stage de caminhos independentes', async () => {
  const r = await start()
  await launched()
  await writeFile(join(r.lanes[0].path, 'novo.txt'), 'agente')
  await writeFile(join(repo, 'novo.txt'), 'local')
  await writeFile(join(repo, 'outro.txt'), 'stage')
  await git(repo, ['add', 'outro.txt'])
  const before = (await git(repo, ['write-tree'])).stdout.toString()
  lanes.forEach((l) => l.finish())
  await ready(r)
  const { digest } = await service.preview(r.id, 0)
  await expect(service.choose(r.id, 0, digest)).rejects.toThrow()
  expect(await readFile(join(repo, 'novo.txt'), 'utf8')).toBe('local')
  await rm(join(repo, 'novo.txt'))
  await service.choose(r.id, 0, digest)
  expect(await readFile(join(repo, 'novo.txt'), 'utf8')).toBe('agente')
  expect((await git(repo, ['write-tree'])).stdout.toString()).toBe(before)
})

it('mede a conta uma vez por etapa, estima por tokens e guarda o histórico mesmo após descarte', async () => {
  let reads = 0,
    events = 0
  const resetsAt = new Date(Date.now() + 86400000).toISOString()
  service = createRaces({
    db,
    makeSession,
    usage: {
      observe: () => {
        events++
      },
      async read(engine) {
        expect(engine).toBe('claude')
        const initial = ++reads === 1
        if (initial) expect(lanes).toHaveLength(0)
        const limit = { resetsAt, label: null, severity: 'normal' }
        return {
          accountHash: 'identidade-temporaria',
          limits: [
            { ...limit, group: 'weekly', kind: 'weekly_scoped', label: 'Fable', percent: 90 },
            { ...limit, group: 'session', kind: 'session', percent: initial ? 20 : 24 },
            { ...limit, group: 'weekly', kind: 'weekly_all', percent: initial ? 10 : 11 },
          ],
        }
      },
    },
  })
  const r = await start()
  await launched()
  const text = 'Começo' + 'x'.repeat(33000) + 'fim'
  await writeFile(join(r.lanes[0].path, 'base.txt'), 'alteração histórica')
  for (const [i, l] of r.lanes.entries()) {
    const p = lanes.find((p) => p.opts.projectPath === l.path)!
    p.emit('event', { kind: 'raw', raw: { type: 'rate_limit_event', rate_limit_info: {} } })
    p.emit('event', {
      kind: 'result',
      resultText: text,
      costUsd: 0.11,
      tokens: { input: i ? 300 : 100, output: 0, cachedInput: 0, total: i ? 300 : 100, reasoning: 0 },
    })
    p.status = 'needs_attention'
    p.emit('status', p.status)
  }
  await ready(r)
  expect(reads).toBe(2)
  expect(events).toBe(2)
  await service.discard(r.id)
  const reopened = createRaces({ db, makeSession })
  const saved = reopened.get(r.id)
  expect(saved.lanes.map((l) => l.quotaShare)).toEqual([0.25, 0.75])
  expect(saved.quotas).toMatchObject([{ session: { delta: 4 }, weekly: { delta: 1 }, finished: true }])
  expect(saved.lanes[0].text.length).toBeLessThan(text.length)
  expect(saved.decidedAt).toBeTruthy()
  expect(saved.lanes.some((l) => existsSync(l.path))).toBe(false)
  const archive = await reopened.archive(r.id, 0)
  expect(archive.diff).toContain('alteração histórica')
  expect(archive.answers[0]).toMatchObject({ text, input: 100, tokens: 100 })
  // O histórico local mantém o conteúdo. A exportação D3 leva só a comparação.
  const report = await reopened.detailedHistory(r.id)
  const exported = await reopened.report(r.id)
  expect(exported.version).toBe(2)
  expect(exported.lanes[0]).not.toHaveProperty('answers')
  expect(exported.lanes[0]).not.toHaveProperty('diff')
  expect(report.lanes[0]).toMatchObject(archive)
  expect(JSON.stringify(report)).not.toContain('identidade-temporaria')
})
it('pagina todas as corridas mesmo com datas repetidas e mantém abertas antigas na primeira página', async () => {
  const store = raceStore(db)
  for (let i = 0; i < 103; i++)
    store.save({
      id: 'id' + i,
      created: Math.floor(i / 2),
      status: i ? 'discarded' : 'ready',
      projectId,
      project: 'App',
      lanes: [],
      prompt: 'teste',
      branch: 'main',
      top: repo,
      head: 'abc',
    })
  const first = store.list()
  expect(first).toHaveLength(51)
  expect(first.at(-1)?.id).toBe('id0')
  const next = store.list(first[49].id)
  const last = store.list(next[49].id)
  expect(new Set([...first, ...next, ...last].map((r) => r.id)).size).toBe(103)
})

it('para e descarta preservando o histórico, depois apaga só o Race escolhido', async () => {
  const app = Fastify()
  service = registerRaces(app, { db, makeSession })
  try {
    const r = await start()
    await launched()
    const url = '/api/races/' + r.id
    expect((await app.inject({ method: 'DELETE', url })).statusCode).toBe(400)
    expect(lanes.every(l => l.status === 'working')).toBe(true)
    const discarded = await app.inject({ method: 'POST', url: url + '/discard?stop=true' })
    expect(discarded.json()).toMatchObject({ status: 'discarded' })
    expect(lanes.every(l => l.status === 'stopped')).toBe(true)
    expect(r.lanes.some(l => existsSync(l.path))).toBe(false)
    expect((await service.archive(r.id, 0)).answers[0].text).toBe('progresso')
    const other = await start()
    expect((await app.inject({ method: 'DELETE', url })).statusCode).toBe(204)
    expect(service.list().map(x => x.id)).toEqual([other.id])
    expect(() => service.get(r.id)).toThrow()
    await expect(service.archive(r.id, 0)).rejects.toThrow()
    expect((await app.inject({ method: 'DELETE', url: '/api/races/' + other.id + '?stop=true' })).statusCode).toBe(204)
    expect(service.list()).toEqual([])
    expect(db.prepare('SELECT * FROM race_archives').all()).toEqual([])
    expect(other.lanes.some(l => existsSync(l.path))).toBe(false)
    expect(await readFile(join(repo, 'base.txt'), 'utf8')).toBe('base\n')
  } finally {
    await app.close()
  }
})
it('só apaga o histórico após a limpeza e preserva uma pasta que não pertence à corrida', async () => {
  const r = await start()
  await launched()
  lanes.forEach(l => l.finish())
  await ready(r)
  const path = r.lanes[0].path
  await git(repo, ['worktree', 'remove', '--force', '--', path])
  await mkdir(path)
  await writeFile(join(path, 'outra'), 'preservar')
  await expect(service.remove(r.id)).rejects.toThrow(/worktree/)
  expect(service.get(r.id).cleanupError).toBeTruthy()
  expect((await service.archive(r.id, 1)).answers).toHaveLength(1)
  expect(await readFile(join(path, 'outra'), 'utf8')).toBe('preservar')
  await rm(path, { recursive: true })
  await service.remove(r.id)
  expect(service.list()).toEqual([])
})
it('apagar uma corrida aplicada mantém o resultado no projeto', async () => {
  const r = await start()
  await launched()
  await writeFile(join(r.lanes[0].path, 'base.txt'), 'aplicado')
  lanes.forEach(l => l.finish())
  await ready(r)
  await service.choose(r.id, 0, r.lanes[0].digest)
  await service.remove(r.id)
  expect(await readFile(join(repo, 'base.txt'), 'utf8')).toBe('aplicado')
  expect(service.list()).toEqual([])
})

it('recupera o estouro antigo só com a árvore original e aplica até o fim de um diff grande', async () => {
  const r = await start()
  await launched()
  const a = r.lanes[0]
  const content = 'a'.repeat(9 * 1024 * 1024) + 'fim\n'
  await writeFile(join(a.path, 'grande.txt'), content)
  lanes.forEach(p => p.finish())
  await ready(r)
  expect(a.status).toBe('completed')
  const digest = a.digest
  expect((await service.preview(r.id, 0)).truncated).toBe(true)
  const archive = raceStore(db)
  a.archiveError = 'git diff --binary --full-index --no-color ' + r.head + ' ' + a.tree + ' -- falhou (-1): saída acima de 8388608 bytes'
  a.status = 'failed'
  delete a.tree
  delete a.digest
  await archive.archive(r, 0, { answers: [{ text: 'resultado anterior', at: 2 }] })
  await writeFile(join(a.path, 'base.txt'), 'alterado')
  await expect(service.refresh(r.id, 0, undefined)).rejects.toThrow(/mudou/)
  await writeFile(join(a.path, 'base.txt'), 'base\n')
  const recovered = await service.refresh(r.id, 0, undefined)
  expect(recovered.lanes[0]).toMatchObject({ status: 'completed', digest })
  expect(recovered.lanes[0].archiveError).toBeUndefined()
  expect((await service.archive(r.id, 0)).answers[0].text).toBe('resultado anterior')
  expect((await archive.readArchive(r.id, 0)).diff?.endsWith('fim\n')).toBe(true)
  await service.choose(r.id, 0, digest)
  expect((await readFile(join(repo, 'grande.txt'), 'utf8')) === content).toBe(true)
})

it('conversa com A após o erro do diff antigo só se a árvore ainda for a mesma', async () => {
  const r = await start()
  await launched()
  lanes.forEach(p => p.finish())
  await ready(r)
  const a = r.lanes[0]
  const elapsed = laneTime(a)
  a.sessionId = 'original-A'
  a.archiveError = 'git diff --binary --full-index --no-color ' + r.head + ' ' + a.tree + ' -- falhou (-1): saída acima de 8388608 bytes'
  a.status = 'failed'
  delete a.tree
  delete a.digest
  raceStore(db).save(r)
  const body = { mode: 'test', prompt: 'Explique o resultado', dictated: true }
  await writeFile(join(a.path, 'base.txt'), 'outra versão')
  await expect(service.interact(r.id, 0, body)).rejects.toThrow(/mudou/)
  expect(lanes).toHaveLength(2)
  expect(service.get(r.id).lanes[0].archiveError).toBe(a.archiveError)
  await writeFile(join(a.path, 'base.txt'), 'base\n')
  await service.interact(r.id, 0, body)
  await expect.poll(() => lanes.length).toBe(3)
  expect(lanes[2].opts.resumeSessionId).toBe('original-A')
  expect(lanes[2].prompt).toBe(DICTATION_NOTE + '\n\n' + body.prompt)
  lanes[2].finish()
  await ready(r)
  const saved = service.get(r.id).lanes[0]
  expect(saved.status).toBe('completed')
  expect(saved.archiveError).toBeUndefined()
  expect(saved.turns?.[0]).toMatchObject(body)
  expect(laneTime(saved)).toBe(elapsed)
  expect(await service.messages(r.id, 0)).toEqual([{ turn: -1, text: 'Resolvido' }])
  expect(await service.messages(r.id, 1)).toEqual([])
})

it('retoma cada conversa na própria pasta e separa teste, pausa e retomada inclusive após reabrir', async () => {
  const r = await start()
  await launched()
  const [a, b] = r.lanes
  for (const [i, lane] of r.lanes.entries()) {
    const agent = lanes.find(p => p.opts.projectPath === lane.path)!
    agent.emit('event', { kind: 'init', sessionId: 'original-' + i, model: 'opus' })
    agent.finish()
  }
  await ready(r)
  const initial = laneTime(a)
  const paused = laneTime(b)
  const oldDigest = a.digest
  await service.close()
  service = createRaces({ db, makeSession })
  await expect(service.interact(r.id, 0, { mode: 'test', prompt: ' ' })).rejects.toThrow()
  await service.interact(r.id, 0, { mode: 'resume', prompt: 'termine', sessionId: 'vizinho', path: repo })
  await expect(service.interact(r.id, 0, { mode: 'test', prompt: 'duplicado' })).rejects.toThrow()
  await service.interact(r.id, 1, { mode: 'test', prompt: 'suba serviços' })
  await expect.poll(() => lanes.length).toBe(4)
  const agent = lanes.slice(2).find(p => p.opts.projectPath === a.path)!
  const test = lanes.slice(2).find(p => p.opts.projectPath === b.path)!
  expect(agent.opts).toMatchObject({ resumeSessionId: 'original-0', model: 'opus', effort: 'high', sandboxSource: repo })
  expect(test.opts.resumeSessionId).toBe('original-1')
  expect(test.prompt).toBe('suba serviços')
  expect(agent.prompt).toBe('termine')
  expect(laneTime(service.get(r.id).lanes[1], Date.now() + 90000)).toBe(paused)
  await writeFile(join(a.path, 'base.txt'), 'continuou\n')
  agent.finish()
  test.finish()
  await ready(r)
  const result = service.get(r.id)
  const turn = result.lanes[0].turns![0]
  expect(laneTime(result.lanes[0])).toBe(initial + turn.ended! - turn.started)
  expect(result.lanes[0].tokens).toBe(184)
  expect(result.lanes[1].tokens).toBe(92)
  expect(result.lanes[1].turns![0]).toMatchObject({ tokens: 92, mode: 'test', costUsd: 0.08 })
  expect(laneTime(result.lanes[1])).toBe(paused)
  const history = await service.archive(r.id, 0)
  expect(history.answers.map(x => x.turn)).toEqual([undefined, 0])
  expect(history.diff).toContain('+continuou')
  expect(history.revisions).toEqual([oldDigest])
  expect((await service.archive(r.id, 0, oldDigest)).diff).toBe('')
  await expect(service.choose(r.id, 0, oldDigest)).rejects.toThrow()
  await service.interact(r.id, 0, { mode: 'test', prompt: 'só confira' })
  service.stop(r.id, 0)
  await ready(r)
  expect(service.get(r.id).lanes[0].status).toBe('completed')
  expect(service.get(r.id).lanes[0].turns?.at(-1)?.status).toBe('stopped')
  await service.remove(r.id)
  expect(db.prepare('SELECT * FROM race_revisions').all()).toEqual([])
})

it('terminais de teste isolam as pastas e conexões e encerram antes de remover cópias', async () => {
  const paths: string[] = []
  const exits: string[] = []
  const tm = createTerminalManager({ ptyFactory(_, __, {cwd}) {
    paths.push(cwd)
    let end = (_: { exitCode: number }) => {}
    return {
      onData() {}, onExit(cb) { end = cb }, write() {}, resize() {},
      kill() { expect(existsSync(cwd)).toBe(true); exits.push(cwd); end({exitCode: 0}) },
    }
  } })
  service = createRaces({ db, makeSession, terminalManager: tm })
  const r = await start()
  await launched()
  lanes.forEach(l => l.finish())
  await ready(r)
  const first = await service.openShell(r.id, 0)
  const reconnect = await service.openShell(r.id, 0, true)
  const second = await service.openShell(r.id, 1)
  expect(first.wsUrl).toBe(reconnect.wsUrl)
  expect(first.token).not.toBe(reconnect.token)
  expect(second.wsUrl).not.toBe(first.wsUrl)
  expect(paths).toEqual(r.lanes.map(l => l.path))
  await expect(service.choose(r.id, 0, r.lanes[0].digest)).rejects.toThrow(/terminais/)
  await service.endShell(r.id, 0)
  await expect(service.openShell(r.id, 0, true)).rejects.toThrow()
  await writeFile(join(paths[0], 'base.txt'), 'feito à mão')
  await expect(service.preview(r.id, 0)).rejects.toThrow(/mudou/)
  await service.refresh(r.id, 0, r.lanes[0].digest)
  expect((await service.preview(r.id, 0)).diff).toContain('+feito à mão')
  await service.discard(r.id)
  expect(exits).toEqual(paths)
  await expect(service.openShell(r.id, 0)).rejects.toThrow()
  await expect(service.interact(r.id, 0, {mode: 'test', prompt: 'teste'})).rejects.toThrow()
})

const recipe={version:1,name:'Verificar solução',executable:'node',args:['check.cjs'],directory:'.claudinei',
  limits:{timeMs:2500,bytes:4096,memoryMiB:256,processes:32},prerequisites:['fixture.json'],criterion:'exit-0',control:true}
async function withRecipe(script='process.exit(0)',custom:unknown=recipe){
  await mkdir(join(repo,'.claudinei'),{recursive:true})
  await writeFile(join(repo,'.claudinei/race.json'),JSON.stringify(custom))
  await writeFile(join(repo,'.claudinei/check.cjs'),script)
  await writeFile(join(repo,'.claudinei/fixture.json'),'{}')
  await git(repo,['add','.claudinei'])
  await git(repo,['commit','-qm','referência'])
}
it('congela a receita e o conteúdo pela base, mesmo com edições não incluídas',async ctx=>{
  await withRecipe()
  const pre=await service.prepare(projectId)
  if(pre.issue==='isolation') {console.warn('Sem isolamento comprovado');return ctx.skip()}
  expect(pre.recipe).toMatchObject({...recipe,head:pre.head})
  await writeFile(join(repo,'.claudinei/check.cjs'),'process.exit(42)')
  const input={projectId,...await raceBase(repo),lanes:choices,prompt:'igual'}
  await expect(service.start({...input,recipe:'outra'})).rejects.toThrow()
  expect(lanes).toHaveLength(0)
  const r=await service.start({...input,recipe:pre.recipe!.id})
  await launched()
  expect(lanes.map(l=>l.prompt)).toEqual(['igual','igual'])
  expect(r.recipe).toEqual(pre.recipe)
  expect(raceStoreRead(db,r.id)?.recipe).toEqual(pre.recipe)
})
function raceStoreRead(db:Db,id:string){
  return JSON.parse((db.prepare('select data from races where id=?').get(id) as any).data)
}
it('preserva o Race manual quando o isolamento está desligado',async()=>{
  await withRecipe()
  const old=process.env.RACE_D0_DISABLE
  process.env.RACE_D0_DISABLE='1'
  try{
    expect(await service.prepare(projectId)).toMatchObject({issue:'isolation'})
    await expect(service.start({projectId,...await raceBase(repo),lanes:choices,prompt:'igual',recipe:'x'})).rejects.toThrow()
    expect(lanes).toHaveLength(0)
    expect((await start()).recipe).toBeUndefined()
  }finally{if(old===undefined) delete process.env.RACE_D0_DISABLE;else process.env.RACE_D0_DISABLE=old}
})
it.each([{directory:'../fora'},{args:['../fora']},{limits:{...recipe.limits,timeMs:999999}},{executable:'sh'},{version:2}])('recusa receita inválida %j',async patch=>{
  await withRecipe('',{...recipe,...patch})
  expect((await service.prepare(projectId)).issue).toBe('invalid')
})
it('confere a revisão de catálogo antes de criar o primeiro processo',async()=>{
  const b={engine:'codex',model:'',effort:'auto',catalogRevision:'antiga'}
  await expect(service.start({projectId,...await raceBase(repo),lanes:[choices[0],b],prompt:'igual'})).rejects.toThrow()
  expect(service.list()).toHaveLength(0)
  expect(lanes).toHaveLength(0)
})
it('usa a permissão da sessão escolhida e recusa se ela mudar depois da prévia',async()=>{
  terminal('restrita','plan')
  terminal('livre','bypassPermissions')
  const before=await service.prepare(projectId,'restrita')
  expect(before.modes.claude).toBe('plan')
  const input={projectId,...await raceBase(repo),source:'restrita',modes:before.modes,lanes:choices,prompt:'igual'}
  db.prepare("update sessions set permission_mode='bypassPermissions' where local_id='restrita'").run()
  await expect(service.start(input)).rejects.toThrow()
  expect(lanes).toHaveLength(0)
  db.prepare("update sessions set permission_mode='plan' where local_id='restrita'").run()
  expect((await service.start(input)).lanes.every(l=>l.permissionMode==='plan')).toBe(true)
})
it('recusa um repositório sem HEAD e abre histórico sem receita',async()=>{
  const empty=join(root,'novo')
  await mkdir(empty);await git(empty,['init','-q'])
  const p=createProjectsService(db).create({name:'Novo',path:empty})
  await expect(service.prepare(p.id)).rejects.toThrow()
  const r=await start()
  service.stop(r.id);await ready(r)
  expect(service.get(r.id).recipe).toBeUndefined()
})

async function automatic(ctx:{skip:()=>never},script:string,custom:unknown=recipe){
  await withRecipe(script,custom)
  const pre=await service.prepare(projectId)
  if(pre.issue==='isolation'){console.warn('ISOLAMENTO INDISPONÍVEL · validação do Race pulada');return ctx.skip()}
  expect(pre.recipe).toBeTruthy()
  const race=await service.start({projectId,...await raceBase(repo),recipe:pre.recipe!.id,prompt:'igual',lanes:choices})
  await launched()
  const finish=async()=>{
    lanes.forEach(l=>l.finish())
    await ready(race)
  }
  return {race,finish}
}
async function checks(id:string){
  await expect.poll(async()=>(await service.validation(id))?.finished,{timeout:12000,interval:45}).toBeTruthy()
  return (await service.validation(id))!
}
it('D2 mede árvore e binário completos, ignora a troca do teste, compara com a base e detecta mudança posterior',async ctx=>{
  const script=`const fs=require('node:fs')
    const data=fs.readFileSync('../shared/bin.dat')
    if(data.length!==1048577||data[1048576]!==42) process.exit(2)
    fs.writeFileSync('../shared/apenas-no-teste','ok')
    console.log('referência')`
  const bytes=Buffer.alloc(1048577,0);bytes[1048576]=42
  await writeFile(join(repo,'bin.dat'),bytes)
  await git(repo,['add','bin.dat'])
  const {race,finish}=await automatic(ctx,script)
  const [a,b]=race.lanes
  await writeFile(join(b.path,'bin.dat'),Buffer.alloc(1048577))
  await writeFile(join(b.path,'.claudinei/check.cjs'),'process.exit(0)')
  await finish()
  const ended=race.ended,elapsed=race.lanes.map(l=>laneTime(l))
  const result=await checks(race.id)
  expect(result.control?.status).toBe('passed')
  expect(result.lanes.map(l=>l.status)).toEqual(['passed','regression'])
  expect(result.lanes[1].changedReferences).toBe(true)
  expect(result.lanes[0]).toMatchObject({digest:a.digest,tree:a.tree,head:race.head,independent:false})
  expect(result.lanes[0].output).toContain('referência')
  expect(result.lanes[0].durationMs).toBeGreaterThan(0)
  expect(race.ended).toBe(ended)
  expect(race.lanes.map(l=>laneTime(l))).toEqual(elapsed)
  for(const path of [repo,a.path,b.path]) expect(existsSync(join(path,'apenas-no-teste'))).toBe(false)
  expect((await readFile(join(repo,'bin.dat'))).equals(bytes)).toBe(true)
  await writeFile(join(a.path,'bin.dat'),Buffer.alloc(1048577))
  expect((await service.validation(race.id))!.lanes[0].status).toBe('stale')
  expect((await service.validation(race.id))!.lanes[0].digest).toBe(a.digest)
},30000)
it('D2 conserva o resultado da referência e distingue falha anterior de regressão',async ctx=>{
  const {race,finish}=await automatic(ctx,"console.log('anterior');process.exit(1)")
  await finish()
  const result=await checks(race.id)
  expect(result.control?.status).toBe('failed')
  expect(result.lanes.map(r=>r.status)).toEqual(['preexisting','preexisting'])
  const old=result.id
  await service.validate(race.id)
  const again=await checks(race.id)
  expect(again.id).not.toBe(old)
  expect(again.recipe.id).toBe(result.recipe.id)
},20000)
it('D2 separa tempo esgotado de saída truncada, sem publicar sucesso',async ctx=>{
  const {race,finish}=await automatic(ctx,`const fs=require('node:fs')
    if(fs.existsSync('../shared/tempo'))setInterval(()=>{},500)
    else console.log('X'.repeat(2048))`,{...recipe,control:false,limits:{...recipe.limits,timeMs:900,bytes:512}})
  await writeFile(join(race.lanes[0].path,'tempo'),'')
  await finish()
  const result=await checks(race.id)
  expect(result.lanes.map(r=>r.status)).toEqual(['timeout','output'])
  expect(result.lanes[1].truncated).toBe(true)
  expect(Buffer.byteLength(result.lanes[1].output)).toBeLessThanOrEqual(512)
})
it('D2 falta de dependência é indisponível já na prévia, sem executar no host',async()=>{
  await withRecipe('process.exit(0)',{...recipe,dependencies:'deps/ausentes'})
  expect((await service.prepare(projectId)).issue).toBe('dependencies')
  expect(lanes).toHaveLength(0)
})
it('D2 interrompe o grupo e as tentativas seguintes, sem apagar soluções',async ctx=>{
  const {race,finish}=await automatic(ctx,'setInterval(()=>{},1000)',{...recipe,control:false,limits:{...recipe.limits,timeMs:10000}})
  await finish()
  await expect.poll(async()=>(await service.validation(race.id))?.lanes[0].status).toBe('running')
  await new Promise(resolve=>setTimeout(resolve,250))
  await service.cancelValidation(race.id)
  const result=await checks(race.id)
  expect(result.lanes.map(r=>r.status)).toEqual(['cancelled','cancelled'])
  expect(race.lanes.every(l=>existsSync(l.path))).toBe(true)
})
it('D2 descarta verde quando o participante edita durante a tentativa',async ctx=>{
  const {race,finish}=await automatic(ctx,'setTimeout(()=>process.exit(0),500)',{...recipe,control:false})
  await finish()
  await expect.poll(async()=>(await service.validation(race.id))?.lanes[0].status).toBe('running')
  await writeFile(join(race.lanes[0].path,'mudou.txt'),'nova revisão')
  const result=await checks(race.id)
  expect(result.lanes[0].status).toBe('stale')
  expect(result.lanes[1].status).toBe('passed')
})
it('D2 nunca executa em corridas manuais nem após desligar a proteção',async ctx=>{
  const {race,finish}=await automatic(ctx,'process.exit(0)')
  const old=process.env.RACE_D0_DISABLE
  process.env.RACE_D0_DISABLE='1'
  try{
    await finish()
    const result=await checks(race.id)
    expect(result.lanes.every(c=>c.status==='unavailable')).toBe(true)
  }finally{if(old===undefined)delete process.env.RACE_D0_DISABLE;else process.env.RACE_D0_DISABLE=old}
  await service.discard(race.id)
  const manual=await start()
  expect(await service.validation(manual.id)).toBeUndefined()
  await expect(service.validate(manual.id)).rejects.toThrow()
})

it('D2 fixa todas as revisões antes da base e não troca a solução pela editada na fila',async ctx=>{
  const {race,finish}=await automatic(ctx,"setTimeout(()=>{},300)")
  await finish()
  await expect.poll(async()=>(await service.validation(race.id))?.control?.status).toBe('running')
  const lane=race.lanes[1]
  await writeFile(join(lane.path,'alterado'),'mudou durante o controle')
  const v=await checks(race.id)
  expect(v.lanes[1]).toMatchObject({digest:lane.digest,status:'stale'})
})
it('D2 mantém dependências e package.json de referência, mesmo que o participante os altere',async ctx=>{
  await mkdir(join(repo,'deps/lib'),{recursive:true})
  await mkdir(join(repo,'.claudinei'))
  await writeFile(join(repo,'deps/lib/index.js'),'module.exports=42')
  await writeFile(join(repo,'.claudinei/package.json'),JSON.stringify({name:'teste',scripts:{test:'node check.cjs'}}))
  await git(repo,['add','deps'])
  const {race,finish}=await automatic(ctx,
    "if(require('lib')!==42) process.exit(1); console.log('teste original')",
    {...recipe,control:false,executable:'npm',args:['test'],dependencies:'deps',prerequisites:['check.cjs']})
  const lane=race.lanes[1]
  await writeFile(join(lane.path,'deps/lib/index.js'),'throw Error()')
  await writeFile(join(lane.path,'.claudinei/package.json'),'{}')
  await finish()
  const v=await checks(race.id)
  expect(v.lanes.map(l=>l.status),v.lanes[0].output).toEqual(['passed','passed'])
  expect(v.lanes[1].changedReferences).toBe(true)
  expect(v.lanes[1].output).toContain('teste original')
  expect(existsSync(join(tmpdir(),'claudinei-race-test-'+v.id))).toBe(false)
})
it('D2 ao reabrir limpa só a área marcada da tentativa interrompida com processo morto',async()=>{
  const r=await start()
  await launched();lanes.forEach(l=>l.finish());await ready(r)
  for (const mode of ['valid','other','linked','reused','reboot','live']) {
    const id=crypto.randomUUID()
    const dir=join(tmpdir(),'claudinei-race-test-'+id)
    await mkdir(dir,{mode:0o700})
    const v={id,raceId:r.id,lanes:[{status:'running'},{status:'pending'}]}
    try {
      await writeFile(join(dir,'.owner'),mode==='other'?'outra área':id)
      if(mode==='linked')await link(join(dir,'.owner'),join(dir,'copy'))
      raceStore(db).saveValidation(v as never)
      if(mode==='reused')db.prepare("UPDATE race_validations SET process_start='0' WHERE id=?").run(id)
      else if(mode==='reboot')db.prepare("UPDATE race_validations SET boot_id='outro' WHERE id=?").run(id)
      else if(mode!=='live')db.prepare('UPDATE race_validations SET owner=? WHERE id=?').run(2147483647,id)
      const reopened=createRaces({db,makeSession})
      try {
        const result=await reopened.validation(r.id)
        expect(result?.lanes.map(c=>c.status)).toEqual(mode==='live'?['running','pending']:['cancelled','cancelled'])
        expect(existsSync(dir)).toBe(['other','linked','live'].includes(mode))
      } finally {await reopened.close()}
    } finally {await rm(dir,{recursive:true,force:true})}
  }
})
it('D2 outra cabeça com o mesmo conteúdo exige tentativa nova',async ctx=>{
  const {race,finish}=await automatic(ctx,'process.exit(0)',{...recipe,control:false})
  await finish()
  const v=await checks(race.id)
  await git(race.lanes[1].path,['commit','--allow-empty','-qm','nova cabeça'])
  expect((await service.validation(race.id))!.lanes.map(c=>c.status)).toEqual(['passed','stale'])
  const reopened=createRaces({db,makeSession})
  try {
    expect((await reopened.validation(race.id))!.lanes[1]).toMatchObject({status:'stale',digest:v.lanes[1].digest})
  } finally {await reopened.close()}
})

it.each(['link','lfs','nome'])('D2 recusa %s na própria prévia',async kind=>{
  if(kind==='link')await symlink('base.txt',join(repo,'atalho'))
  if(kind==='nome')await writeFile(join(repo,'nome\\perigoso'),'')
  if(kind==='lfs')await writeFile(join(repo,'foto'),'version https://git-lfs.github.com/spec/v1\noid sha256:'+'a'.repeat(64)+'\nsize 10000\n')
  await git(repo,['add','.'])
  await withRecipe()
  expect((await service.prepare(projectId)).issue).toBe(kind==='lfs'?'lfs':'invalid')
})
it('D2 detecta edição do manifesto, modo e dependência nova e admite link interno',async ctx=>{
  await mkdir(join(repo,'deps/.bin'),{recursive:true})
  await writeFile(join(repo,'deps/cli'),'x',{mode:0o755})
  await symlink('../cli',join(repo,'deps/.bin/cli'))
  await git(repo,['add','deps'])
  const {race,finish}=await automatic(ctx,"if(require('fs').readFileSync('/work/node_modules/.bin/cli','utf8')!=='x')process.exit(1)",{...recipe,dependencies:'deps'})
  await writeFile(join(race.lanes[0].path,'.claudinei/race.json'),'{}')
  await writeFile(join(race.lanes[1].path,'deps/nova'),'x')
  await finish()
  const v=await checks(race.id)
  for(const c of v.lanes) expect(c).toMatchObject({status:'passed',changedReferences:true})
  await writeFile(join(race.lanes[0].path,'.claudinei/race.json'),JSON.stringify({...recipe,dependencies:'deps'}))
  await chmod(join(race.lanes[0].path,'deps/cli'),0o644)
  await service.validate(race.id)
  expect((await checks(race.id)).lanes[0].changedReferences).toBe(true)
},25000)
it('D2 distingue saída binária, código e falha inconclusiva',async ctx=>{
  const {race,finish}=await automatic(ctx,`const x=require('fs').readFileSync('../shared/base.txt','utf8')
    process.stdout.write(Buffer.from([x==='a'?255:254]));process.exitCode=x==='b'?2:1`)
  await writeFile(join(race.lanes[0].path,'base.txt'),'a')
  await writeFile(join(race.lanes[1].path,'base.txt'),'b')
  await finish()
  const v=await checks(race.id)
  expect(v.lanes.map(c=>c.status)).toEqual(['inconclusive','inconclusive'])
  expect(v.lanes[0].output).toBe(v.control!.output)
  expect(v.lanes[0].outputHash).not.toBe(v.control!.outputHash)
})
it('D2 prévia durante teste e escolha com digest errado não cancelam a bateria',async ctx=>{
  const {race,finish}=await automatic(ctx,'setTimeout(()=>{},450)',{...recipe,control:false})
  await finish()
  await expect.poll(async()=>(await service.validation(race.id))?.lanes[0].status).toBe('running')
  await new Promise(r=>setTimeout(r,120))
  const pre=service.prepare(projectId)
  await expect(service.choose(race.id,0,'errado')).rejects.toThrow()
  expect((await pre).recipe?.id).toBe(race.recipe!.id)
  expect((await service.validation(race.id))?.finished).toBeUndefined()
  expect((await checks(race.id)).lanes.map(c=>c.status)).toEqual(['passed','passed'])
  await service.choose(race.id,0,race.lanes[0].digest,{proof:(await service.preview(race.id,0)).review!.proof,confirm:'apply'})
  expect((await service.validation(race.id))!.lanes[0]).toMatchObject({status:'passed',copyRemoved:true})
},20000)
it('D2 recusa alteração do filtro e evita rodá-lo novamente na consulta',async ctx=>{
  const counter=join(root,'contador')
  await git(repo,['config','filter.local.clean','echo chamada >>'+counter+'; cat'])
  await writeFile(join(repo,'.gitattributes'),'base.txt filter=local\n')
  await git(repo,['add','.gitattributes'])
  const {race,finish}=await automatic(ctx,'process.exit(0)',{...recipe,control:false})
  await finish()
  await checks(race.id)
  const count=await readFile(counter,'utf8')
  expect(count).toContain('chamada')
  await service.validation(race.id)
  expect(await readFile(counter,'utf8')).toBe(count)
  await git(repo,['config','filter.local.clean','echo ALTERADO >>'+counter+'; cat'])
  expect((await service.validation(race.id))!.lanes[0]).toMatchObject({status:'stale',reason:'filters'})
  expect(await readFile(counter,'utf8')).toBe(count)
})
it('D2 não executa links que saem das dependências',async()=>{
  await mkdir(join(repo,'deps'))
  await symlink('../base.txt',join(repo,'deps/fora'))
  await git(repo,['add','deps'])
  await withRecipe('',{...recipe,dependencies:'deps'})
  expect((await service.prepare(projectId)).issue).toBe('dependencies')
})
it('D2 distingue solução grande de ambiente ausente',async ctx=>{
  const {race,finish}=await automatic(ctx,'process.exit(0)',{...recipe,control:false,limits:{...recipe.limits,timeMs:10000}})
  for(const [n,mb] of [40,57].entries())await writeFile(join(race.lanes[n].path,'massa.bin'),Buffer.alloc(mb*1024*1024))
  await finish()
  expect((await checks(race.id)).lanes.map(l=>l.status)).toEqual(['passed','limits'])
},30000)


it('D2 confere entradas, bytes, modos e nomes nos limites documentados',async()=>{
  const {entries}=await import('../src/race/materialize.js')
  const parse=(data:string)=>entries(Buffer.from(data),recipe as never)
  const row=(name:string,n=1,mode='100644')=>mode+' blob '+'a'.repeat(40)+' '+n+'\t'+name+'\0'
  const full=Array.from({length:25000},(_,i)=>row(String(i))).join('')
  expect(parse(full)).toHaveLength(25000)
  expect(()=>parse(full+row('mais'))).toThrow('limits')
  expect(parse(row('arquivo',56*1024*1024,'100755'))[0].mode).toBe(0o700)
  expect(()=>parse(row('a',56*1024*1024+1))).toThrow('limits')
  for(const name of ['.GiT/x','dir/../f','a\\b','/absolute','\nx'])expect(()=>parse(row(name))).toThrow()
  expect(()=>parse(row('link',2,'120000'))).toThrow()
})
it('D2 revalida os hashes da largada e a pasta preparada depois do comando',async ctx=>{
  const {race,finish}=await automatic(ctx,'setTimeout(()=>{},700)',{...recipe,control:false})
  await finish()
  const id=raceStore(db).lastValidation(race.id)!.id
  const path=join(tmpdir(),'claudinei-race-test-'+id,'0/recipe/check.cjs')
  await expect.poll(()=>existsSync(path),{timeout:4000}).toBe(true)
  await new Promise(r=>setTimeout(r,220))
  await writeFile(path,'process.exit(0)')
  const first=await checks(race.id)
  expect(first.lanes[0]).toMatchObject({status:'unavailable',reason:'reference'})
  const seal=JSON.parse(raceStore(db).seal(race.id)!)
  expect(seal.map((f:any)=>f.sha256)).toEqual(Array(3).fill(expect.stringMatching(/^[a-f0-9]{64}$/)))
  seal[0].sha256='0'.repeat(64)
  db.prepare('UPDATE race_references SET data=? WHERE race_id=?').run(JSON.stringify(seal),race.id)
  await service.validate(race.id)
  expect((await checks(race.id)).lanes[1]).toMatchObject({status:'unavailable',reason:'reference'})
},20000)
it('D2 recusa repetição durante execução, ignora participante parado e cancela no encerramento',async ctx=>{
  const {race}=await automatic(ctx,'setTimeout(()=>{},4000)',{...recipe,control:false,limits:{...recipe.limits,timeMs:9000}})
  service.stop(race.id,1)
  lanes.forEach(l=>l.finish())
  await ready(race)
  await expect.poll(async()=>(await service.validation(race.id))?.lanes[0].status,{timeout:4000}).toBe('running')
  await expect(service.validate(race.id)).rejects.toThrow()
  await service.close()
  expect((await service.validation(race.id))?.lanes.map(l=>l.status)).toEqual(['cancelled','skipped'])
  await expect(service.validate(race.id)).rejects.toThrow()
})
it('D2 a mudança de projeto impede validar e o teto preserva as dez primeiras baterias',async ctx=>{
  const {race,finish}=await automatic(ctx,'process.exit(0)',{...recipe,control:false})
  await finish()
  const v=await checks(race.id)
  db.prepare('UPDATE projects SET path=? WHERE id=?').run(root,projectId)
  await expect(service.validate(race.id)).rejects.toThrow()
  db.prepare('UPDATE projects SET path=? WHERE id=?').run(repo,projectId)
  const store=raceStore(db)
  for(let i=1;i<10;i++)store.saveValidation({...v,id:crypto.randomUUID()})
  await expect(service.validate(race.id)).rejects.toThrow(/dez/)
  expect(db.prepare('SELECT count(*) AS n FROM race_validations').get()).toEqual({n:10})
})
it('D2 ignora substituição de objetos Git para a referência',async ctx=>{
  await withRecipe('process.exit(0)')
  const original=await service.prepare(projectId)
  if(original.issue==='isolation')return ctx.skip('sem isolamento comprovado')
  const oid=(await git(repo,['rev-parse','HEAD:.claudinei/check.cjs'])).stdout.toString().trim()
  const replacement=(await git(repo,['hash-object','-w','--stdin'],{input:'process.exit(1)'})).stdout.toString().trim()
  await git(repo,['replace',oid,replacement])
  const race=await service.start({projectId,...await raceBase(repo),recipe:original.recipe!.id,prompt:'teste',lanes:choices})
  await launched();lanes.forEach(l=>l.finish());await ready(race)
  expect((await checks(race.id)).lanes.map(c=>c.status)).toEqual(['passed','passed'])
})

it('D2 não publica um retrato cujo HEAD mudou durante a leitura',async()=>{
  const race=await start()
  await launched()
  const dir=race.lanes[0].path
  const {revision}=await import('../src/race/git.js')
  const {vi}=await import('vitest')
  const checkpoint=await import('../src/checkpoint/git.js')
  const original=checkpoint.git
  const spy=vi.spyOn(checkpoint,'git').mockImplementation(async(cwd,args,opt)=>{
    const result=await original(cwd,args,opt)
    if(cwd===dir && args.includes('write-tree'))await original(dir,['commit','--allow-empty','-qm','novo'])
    return result
  })
  try{await expect(revision(race,0)).rejects.toThrow(/Revisão mudou/)}
  finally{spy.mockRestore()}
})
it('D2 cancelar na fila é imediato e descartar interrompe a bateria ativa',async ctx=>{
  const {race,finish}=await automatic(ctx,'setTimeout(()=>{},5000)',{...recipe,control:false,limits:{...recipe.limits,timeMs:9000}})
  await finish()
  await expect.poll(async()=>(await service.validation(race.id))?.lanes[0].status,{timeout:4000}).toBe('running')
  const copy={...service.get(race.id),id:crypto.randomUUID()}
  const store=raceStore(db)
  store.freeze(copy,JSON.parse(store.seal(race.id)!))
  await service.validate(copy.id)
  await service.cancelValidation(copy.id)
  expect((await service.validation(copy.id))!.lanes.map(c=>c.status)).toEqual(['cancelled','cancelled'])
  expect((await service.validation(race.id))!.finished).toBeUndefined()
  await service.discard(race.id)
  expect((await service.validation(race.id))!.lanes.map(c=>c.status)).toEqual(['cancelled','cancelled'])
})

it('D1 confere de novo o catálogo de todos os participantes depois de medir a cota',async()=>{
  const {vi}=await import('vitest')
  const {codexMetadata}=await import('../src/engine/codex/codex-metadata.js')
  const spy=vi.spyOn(codexMetadata,'revision').mockReturnValue('00000000-0000-4000-8000-000000000001')
  const other=createRaces({db,makeSession,usage:{read:async()=>{spy.mockReturnValue('00000000-0000-4000-8000-000000000002');return {limits:[]}}}})
  try{
    const r=await other.start({projectId,...await raceBase(repo),prompt:'igual',lanes:[choices[0],{engine:'codex',model:'',effort:'auto',catalogRevision:'00000000-0000-4000-8000-000000000001'}]})
    await ready(r)
    expect(lanes).toHaveLength(0)
    expect(other.get(r.id).lanes.map(l=>l.status)).toEqual(['failed','failed'])
  }finally{spy.mockRestore();await other.close()}
})
it('D1 não aceita origem alheia nem prévia de outra aba mesmo com modo igual',async()=>{
  const other=createProjectsService(db).create({name:'Segundo',path:root}).id
  terminal('fora','plan','idle','claude',other)
  terminal('primeira','plan')
  terminal('segunda','plan')
  const input={projectId,...await raceBase(repo),prompt:'exemplo',lanes:choices}
  await expect(service.prepare(projectId,'fora')).rejects.toThrow()
  await expect(service.start({...input,source:'fora'})).rejects.toThrow()
  const pre=await service.prepare(projectId,'primeira')
  await expect(service.start({...input,source:'segunda',preview:pre.preview,modes:pre.modes})).rejects.toThrow()
  expect(lanes).toHaveLength(0)
})
it('D1 pedido grande é recusado sem criar processo',async()=>{
  await expect(service.start({projectId,...await raceBase(repo),prompt:'x'.repeat(16001),lanes:choices})).rejects.toThrow()
  expect(lanes).toHaveLength(0)
})
it.each(['..','.git','.Git/config','pasta/../lib'])('D1 recusa componente %s em dependências',async dependencies=>{
  await withRecipe('',{...recipe,dependencies})
  expect((await service.prepare(projectId)).issue).toBe('invalid')
})
it('D1 recusa o manifesto que é um link',async()=>{
  await withRecipe()
  const path=join(repo,'.claudinei/race.json')
  await rm(path)
  await symlink('fixture.json',path)
  await git(repo,['commit','-qam','link'])
  expect((await service.prepare(projectId)).issue).toBe('invalid')
})

it('D3 preserva a comparação por tentativa, a interrupção e a cota da conta depois de reabrir o banco', async ctx => {
  await service.close()
  let n = 0
  const now = Date.now()
  service = createRaces({ db, makeSession, usage: { observe() {}, async read() {
    const i = n++
    return { accountHash: 'conta-privada', limits: ['session', 'weekly'].map((group, j) => ({
      kind: j ? 'weekly_all' : 'session', group, severity:'normal', label:null, percent:10+i,
      resetsAt:new Date(now + 3600000 + i*j*60000).toISOString(),
    })) }
  } } })
  const {race, finish} = await automatic(ctx, "console.log('/home/oculto/privado');if(require('fs').existsSync('../shared/erro')) process.exit(3)")
  await writeFile(join(race.lanes[1].path,'erro'),'conteúdo')
  await finish()
  const first = await checks(race.id)
  const next = await service.validate(race.id)
  await expect(service.cancelValidation(race.id,first.id)).rejects.toThrow()
  await service.cancelValidation(race.id,next.id)
  await service.close()
  const path = join(root, 'reinicio.db')
  await db.backup(path)
  db.close()
  db = openDb(path)
  const app = Fastify()
  service = registerRaces(app, {db, makeSession})
  try {
    const base = '/api/races/'+race.id
    const reply = await app.inject(base+'/comparison')
    expect(reply.statusCode).toBe(200)
    const report = reply.json()
    expect(report.version).toBe(2)
    expect(report.attempts).toHaveLength(2)
    const [latest, initial] = report.attempts
    expect(latest).toMatchObject({id:next.id, lanes:[{status:'cancelled'},{status:'cancelled'}]})
    expect(initial).toMatchObject({id:first.id, recipe:{id:first.recipe.id,version:1,executable:'node'},
      control:{status:'passed'}, lanes:[{status:'passed',digest:race.lanes[0].digest},
        {status:'regression',code:3,outputHash:first.lanes[1].outputHash}]})
    expect(initial.lanes[1].durationMs).toBeGreaterThan(0)
    expect(initial.evidence.lanes[0]).toMatchObject({developmentMs:laneTime(race.lanes[0]),tokens:92,
      costUsd:0.08,priced:1,results:1,coverage:'complete'})
    expect(initial.evidence.quotas[0]).toMatchObject({shared:true,session:{delta:1},weekly:{issue:'reset'}})
    expect(JSON.stringify(report)).not.toMatch(/oculto|conta-privada|Resolvido|quotaShare|check\.cjs|\.claudinei|igual|conteúdo|"output":/)
    await service.discard(race.id)
    const download = await app.inject(base+'/report')
    expect(download.headers['content-disposition']).toContain('attachment')
    expect(download.json()).toMatchObject({version:2,status:'discarded',attempts:[{id:next.id},
      {id:first.id,lanes:[{status:'passed',copyRemoved:true},{status:'regression',copyRemoved:true}]}]})
    expect(download.body).not.toContain(root)
    expect(download.body).not.toContain('oculto')
  } finally { await app.close() }
},30000)

it('D3 distingue Testar sem mudança, Testar com alteração e Retomar sem perder o retrato antigo', async ctx => {
  const {race,finish} = await automatic(ctx,'process.exit(0)')
  lanes.forEach((p,i)=>p.emit('event',{kind:'init',sessionId:'local-'+i,model:'opus'}))
  await finish()
  const original = await checks(race.id)
  const ms = laneTime(race.lanes[0])
  for (const [i,mode] of ['test','test','resume'].entries()) {
    const lane = i===2 ? 1 : 0
    await service.interact(race.id,lane,{mode,prompt:'mensagem particular'})
    await expect.poll(()=>lanes[2+i]?.status).toBe('working')
    const during = await service.comparison(race.id)
    if (!lane) expect(during.lanes[0].developmentMs).toBe(ms)
    if (i===1) await writeFile(join(race.lanes[0].path,'novo.txt'),'nova versão')
    lanes[2+i].finish()
    await ready(race)
    expect((await service.validation(race.id))!.lanes[lane].status).toBe(i===0?'passed':'stale')
  }
  await service.discard(race.id)
  const report = await service.comparison(race.id)
  expect(report.lanes[0]).toMatchObject({developmentMs:ms, tokens:92,turns:[{mode:'test',tokens:92},{mode:'test',tokens:92}]})
  expect(report.lanes[1].developmentMs!).toBeGreaterThan(laneTime(race.lanes[1]))
  expect(report.lanes[1].tokens).toBe(184)
  expect(report.attempts[0]).toMatchObject({id:original.id,lanes:[{status:'stale',previousStatus:'passed'},{status:'stale'}]})
  expect(report.attempts[0].evidence!.lanes[1].tokens).toBe(92)
  expect(JSON.stringify(report)).not.toContain('mensagem particular')
},30000)

it('D3 exporta histórico manual antigo sem vazar conversas, segredos ou caminhos e sem inventar custos', async () => {
  const app = Fastify()
  service = registerRaces(app,{db,makeSession})
  try {
    const key = 'ghp'+'_'+'aB7cD9'.repeat(6)
    const race = await start()
    await launched()
    lanes.forEach(l=>l.finish())
    await ready(race)
    const saved = service.get(race.id)
    delete saved.format
    Object.assign(saved.lanes[0],{actualModel:key, text:key, costUsd:undefined, results:undefined, priced:undefined})
    saved.prompt = key
    raceStore(db).save(saved)
    const direct = await service.report(race.id)
    expect(JSON.stringify(direct)).not.toContain(key)
    const res = await app.inject('/api/races/'+race.id+'/report')
    expect(res.json()).toEqual(JSON.parse(JSON.stringify(direct)))
    expect(res.json()).toMatchObject({version:2,attempts:[],exclusion:'manual'})
    expect(res.json().lanes[0]).toMatchObject({costUsd:null,coverage:'unknown',results:null})
    expect(res.body).not.toContain(key)
    expect(res.body).not.toContain(root)
    expect(service.get(race.id).prompt).toBe(key)
  } finally { await app.close() }
})

it('D3 informa a fração medida por participante e impede o rateio de uma leitura simultânea',async()=>{
  const race=await start()
  await launched()
  const first=lanes.find(l=>l.opts.projectPath===race.lanes[0].path)!
  first.emit('event',{kind:'result',isError:false,costUsd:0,tokens:{input:35,cachedInput:12,output:2}})
  lanes.forEach(l=>l.finish())
  await ready(race)
  const saved=service.get(race.id)
  saved.quotas=[{engine:'claude',overlap:true,session:{issue:'account'},weekly:{issue:'missing'}}]
  raceStore(db).save(saved)
  const summary=await service.report(race.id)
  expect(summary.lanes[0]).toMatchObject({coverage:'partial',results:2,priced:1,costUsd:0.08,tokens:117})
  expect(summary.lanes[1]).toMatchObject({coverage:'complete',results:1,priced:1})
  expect(summary.quotas).toMatchObject([{shared:true,overlap:true,session:{issue:'account'},weekly:{issue:'missing'}}])
  expect(JSON.stringify(summary)).not.toContain('quotaShare')
})

it('D2 detecta solução trocada na preparação, mesmo se o comando passa',async ctx=>{
  const {race,finish}=await automatic(ctx,'setTimeout(()=>{},600)',{...recipe,control:false})
  await finish()
  const id=(await service.validation(race.id))!.id
  const path=join(tmpdir(),'claudinei-race-test-'+id,'0/input/base.txt')
  await expect.poll(()=>existsSync(path)).toBe(true)
  await writeFile(path,'troca')
  expect((await checks(race.id)).lanes[0]).toMatchObject({status:'unavailable',reason:'tree'})
},15000)
it('D2 não inclui logs ignorados e pastas inacessíveis no carimbo',async ctx=>{
  const {race,finish}=await automatic(ctx,'process.exit(0)',{...recipe,control:false})
  const dir=race.lanes[0].path
  await writeFile(join(dir,'.gitignore'),'logs/\n')
  await mkdir(join(dir,'logs'))
  await finish()
  await checks(race.id)
  const {revisionStamp}=await import('../src/race/git.js')
  const stamp=await revisionStamp(race,0)
  await writeFile(join(dir,'logs','run.log'),'atividade')
  await chmod(join(dir,'logs'),0)
  try{
    expect(await revisionStamp(race,0)).toBe(stamp)
    expect((await service.validation(race.id))!.lanes[0].status).toBe('passed')
  }finally{await chmod(join(dir,'logs'),0o700)}
})
it('D2 a validação aceita Testar em curso até a revisão mudar',async ctx=>{
  const {race,finish}=await automatic(ctx,'setTimeout(()=>{},350)',{...recipe,control:false})
  lanes.find(l=>l.opts.projectPath===race.lanes[0].path)!.emit('event',{kind:'init',sessionId:'original',model:'opus'})
  await finish()
  await service.interact(race.id,0,{mode:'test',prompt:'conferir'})
  expect((await checks(race.id)).lanes[0].status).toBe('passed')
  lanes[2].finish()
  await ready(race)
  expect((await service.validation(race.id))!.lanes[0].status).toBe('passed')
},15000)
it('D2 filtro só condiciona validação, o Race manual continua disponível',async()=>{
  const r=await service.start({projectId,...await raceBase(repo),prompt:'teste',lanes:choices})
  await launched()
  await writeFile(join(r.lanes[0].path,'novo'),'texto')
  lanes.forEach(l=>l.finish())
  await ready(r)
  await git(repo,['config','filter.local.clean','cat'])
  await service.preview(r.id,0)
  await service.refresh(r.id,0,r.lanes[0].digest)
  await service.choose(r.id,0,r.lanes[0].digest)
  expect(await readFile(join(repo,'novo'),'utf8')).toBe('texto')
})
it('D2 recusa oito processos na prévia',async()=>{
  await withRecipe('',{...recipe,limits:{...recipe.limits,processes:8}})
  expect((await service.prepare(projectId)).issue).toBe('invalid')
})
it('D2 reserva memória para as páginas de arquivos pequenos',async()=>{
  const {entries}=await import('../src/race/materialize.js')
  const rows=Array.from({length:16385},(_,i)=>'100644 blob abc 1\t'+i+'\0')
  const low={...recipe,limits:{...recipe.limits,memoryMiB:128}}
  expect(()=>entries(Buffer.from(rows.join('')),low as never)).toThrow('limits')
})

it('D2 uma segunda limpeza conserva a prova da cópia já aplicada',async ctx=>{
  const {race,finish}=await automatic(ctx,'process.exit(0)',{...recipe,control:false})
  await finish()
  await checks(race.id)
  const path=race.lanes[1].path
  await git(repo,['worktree','remove','--force','--',path])
  await mkdir(path)
  const partial=await service.choose(race.id,0,race.lanes[0].digest,{proof:(await service.preview(race.id,0)).review!.proof,confirm:'apply'})
  expect(partial.cleanupError).toBeTruthy()
  expect((await service.validation(race.id))!.lanes[1].copyRemoved).toBeFalsy()
  expect((await service.validation(race.id))!.lanes[0]).toMatchObject({status:'passed',copyRemoved:true})
  await rm(path,{recursive:true})
  await service.discard(race.id)
  expect((await service.validation(race.id))!.lanes[0]).toMatchObject({status:'passed',copyRemoved:true})
})
it('D2 diferenças só no sinal são inconclusivas',async ctx=>{
  const {race,finish}=await automatic(ctx,`
    process.kill(process.pid,require('node:fs').existsSync('../shared/segundo')?'SIGTERM':'SIGKILL')`)
  await writeFile(join(race.lanes[1].path,'segundo'),'')
  await finish()
  const v=await checks(race.id)
  expect(v.lanes.map(c=>c.status)).toEqual(['preexisting','inconclusive'])
})
it('D2 carimbo detecta alteração de mesmo tamanho com mtime reposto',async()=>{
  const {revisionStamp}=await import('../src/race/git.js')
  const {utimes}=await import('node:fs/promises')
  const r=await start()
  await launched()
  lanes.forEach(l=>l.finish())
  await ready(r)
  const path=join(r.lanes[0].path,'base.txt')
  await utimes(path,10,10)
  const before=await revisionStamp(r,0)
  await writeFile(path,'outr\n')
  await utimes(path,10,10)
  expect(await revisionStamp(r,0)).not.toBe(before)
})
it('D2 não reutiliza retrato se o segundo carimbo diverge e confere filtros no fim',async ctx=>{
  const {vi}=await import('vitest')
  const gitApi=await import('../src/race/git.js')
  const {race,finish}=await automatic(ctx,'process.exit(0)',{...recipe,control:false})
  await finish()
  await checks(race.id)
  const file=join(race.lanes[0].path,'base.txt')
  await writeFile(file,'base\n')
  const original=gitApi.revision
  const spy=vi.spyOn(gitApi,'revision').mockImplementation(async(r,i)=>{
    const result=await original(r,i)
    if(i===0)await writeFile(file,'mudou')
    return result
  })
  try{expect((await service.validation(race.id))!.lanes[0].status).toBe('stale')}
  finally{spy.mockRestore()}
  const checkpoint=await import('../src/checkpoint/git.js')
  const run=checkpoint.git
  const hook=vi.spyOn(checkpoint,'git').mockImplementation(async(cwd,args,opt)=>{
    const result=await run(cwd,args,opt)
    if(args.includes('write-tree'))await run(repo,['config','filter.teste.clean','cat'])
    return result
  })
  try{await expect(original(race,0)).rejects.toThrow('filters')}finally{hook.mockRestore()}
})
it('D2 trava para atualização impede validar antes da primeira espera',async ctx=>{
  const {race,finish}=await automatic(ctx,'process.exit(0)',{...recipe,control:false})
  await finish()
  await checks(race.id)
  const update=service.refresh(race.id,0,race.lanes[0].digest)
  await expect(service.validate(race.id)).rejects.toThrow()
  await update
})

it('D2 comparar falhas exige sinais iguais mesmo com o mesmo código',async()=>{
  const {compareFailure}=await import('../src/race/validation.js')
  const check={status:'failed' as const,code:null,signal:'SIGTERM' as const,output:'',durationMs:1,independent:false as const,outputHash:'abc'}
  expect(compareFailure(check,check)).toBe('preexisting')
  expect(compareFailure(check,{...check,signal:'SIGKILL'})).toBe('inconclusive')
})

it('D3 evidencia custos zero sem cobertura e omite nome livre, argumentos, caminhos e saída em todas as tentativas',async ctx=>{
  const {race,finish}=await automatic(ctx,"console.log('saida-proibida')",{...recipe,name:'nome-livre-proibido'})
  await finish()
  await checks(race.id)
  const stored=service.get(race.id)
  Object.assign(stored.lanes[0],{costUsd:0,results:1,priced:1})
  raceStore(db).save(stored)
  await writeFile(join(race.lanes[1].path,'.claudinei/check.cjs'),'outra versão')
  await service.validate(race.id)
  await checks(race.id)
  const report=await service.report(race.id)
  expect(report.lanes[0]).toMatchObject({costUsd:null,coverage:'unknown'})
  expect(report.attempts[0].lanes[1]).toMatchObject({status:'passed',changedReferences:true,exclusion:'references',independent:false})
  expect(report.attempts[1].lanes[1]).toMatchObject({status:'stale',exclusion:'stale',independent:false})
  for(const v of report.attempts){
    expect(v.recipe).not.toHaveProperty('name')
    expect(v.recipe).not.toHaveProperty('args')
    for(const entry of [v.control!,...v.lanes]){
      expect(entry.independent).toBe(false)
      expect(entry).not.toHaveProperty('output')
    }
  }
  expect(JSON.stringify(report)).not.toMatch(/nome-livre-proibido|saida-proibida|check\.cjs/)
  await service.discard(race.id)
  const history=raceStore(db).validations(race.id,true)
  expect(history).toHaveLength(2)
  for(const attempt of history){
    for(const c of [attempt.control!,...attempt.lanes])expect(c.output).toContain('saida-proibida')
  }
  expect(history[1].lanes[1]).toMatchObject({status:'stale',previousStatus:'passed'})
},20000)
it('D3 Testar que alterou arquivo invalida inclusive quando o arquivo foi restaurado mais tarde',async ctx=>{
  const {race,finish}=await automatic(ctx,'process.exit(0)',{...recipe,control:false})
  lanes.forEach((p,i)=>p.emit('event',{kind:'init',sessionId:'c'+i,model:'opus'}))
  await finish()
  const v=await checks(race.id)
  await service.interact(race.id,0,{mode:'test',prompt:'Verificar'})
  await expect.poll(()=>lanes.length).toBe(3)
  const file=join(race.lanes[0].path,'base.txt')
  await writeFile(file,'alteração')
  lanes[2].finish()
  await ready(race)
  await writeFile(file,'base\n')
  const report=await service.report(race.id)
  expect(report.attempts[0].lanes[0]).toMatchObject({digest:v.lanes[0].digest,status:'stale',previousStatus:'passed',exclusion:'stale'})
})

async function d4Race(ctx:{skip:()=>never}){
  const data=await automatic(ctx,"if(require('fs').existsSync('../shared/falha'))process.exit(1)")
  const {race}=data
  for(const [i,p] of lanes.entries())p.emit('event',{kind:'init',sessionId:'original-'+i,model:'opus'})
  await writeFile(join(race.lanes[1].path,'falha'),'texto')
  await data.finish()
  const validation=await checks(race.id)
  const request={recipe:validation.recipe.id,attempt:validation.id}
  return {race,validation,request}
}
it('D4 repetir não chama IA, só a tentativa pedida retoma a falha, nunca quem passou',async ctx=>{
  const {race,request}=await d4Race(ctx)
  const v=await service.repeat(race.id,request)
  expect(v.id).not.toBe(request.attempt)
  expect(v.repeatOf).toBe(request.attempt)
  await checks(race.id)
  expect(lanes).toHaveLength(2)
  await expect(service.repeat(race.id,request)).rejects.toThrow()
  await expect(service.validateCurrent(race.id,request)).rejects.toThrow()
  const pay={...request,attempt:v.id,lanes:[1],acceptCost:true}
  for(const change of [{lanes:[0]},{lanes:[1,1]},{acceptCost:false},{recipe:'antiga'},{attempt:'errada'}])
    await expect(service.retry(race.id,{...pay,...change})).rejects.toThrow()
  await service.retry(race.id,pay)
  await expect.poll(()=>lanes.length).toBe(3)
  const original=lanes.find(l=>l.opts.projectPath===race.lanes[1].path)!
  expect(lanes[2].opts.resumeSessionId).toBe('original-'+lanes.indexOf(original))
  expect(lanes[2].prompt).toBe(race.prompt)
  lanes[2].finish()
  await ready(race)
  const report=await service.report(race.id)
  expect(report.attempts).toHaveLength(2)
  expect(report.lanes[0].turns).toHaveLength(0)
  expect(report.lanes[1].turns[0].retryOf).toBe(v.id)
  expect(report.lanes[1].turns[0].retryId).toMatch(/^[a-f0-9-]{36}$/)
  await expect(service.retry(race.id,pay)).rejects.toThrow()
  await expect(service.repeat(race.id,{...request,attempt:v.id})).rejects.toThrow()
  expect(lanes).toHaveLength(3)
},20000)
it('D4 decisão exige o resultado visto, recusa edição, dupla aplicação e descarte concorrente',async ctx=>{
  const {race,request}=await d4Race(ctx)
  const p=await service.preview(race.id,1)
  expect(p.review).toMatchObject({status:'regression',attempt:request.attempt,warning:true})
  const choose=(decision?:object)=>service.choose(race.id,1,p.digest,decision)
  await expect(choose()).rejects.toThrow()
  await expect(choose({proof:p.review!.proof,confirm:'apply'})).rejects.toThrow()
  const consent={proof:p.review!.proof,confirm:'override'}
  await writeFile(join(race.lanes[1].path,'falha'),'outra versão')
  await expect(service.repeat(race.id,request)).rejects.toThrow()
  await expect(choose(consent)).rejects.toThrow()
  await writeFile(join(race.lanes[1].path,'falha'),'texto')
  await service.repeat(race.id,request)
  await checks(race.id)
  await expect(choose(consent)).rejects.toThrow()
  const latest=await service.preview(race.id,1)
  const decision={proof:latest.review!.proof,confirm:'override'}
  const results=await Promise.allSettled([choose(decision),choose(decision),service.discard(race.id)])
  expect(results.map(x=>x.status)).toEqual(['fulfilled','rejected','rejected'])
  expect(await readFile(join(repo,'falha'),'utf8')).toBe('texto')
  expect(service.get(race.id).application).toMatchObject({status:'applied',lane:1,confirm:'override',attempt:latest.review!.attempt})
},20000)
it('D4 não deixa aplicar outra cabeça de conteúdo igual e informa a revisão desatualizada',async ctx=>{
  const {race}=await d4Race(ctx)
  const p=await service.preview(race.id,0)
  await git(race.lanes[0].path,['commit','--allow-empty','-qm','outra'])
  await expect(service.choose(race.id,0,p.digest,{proof:p.review!.proof,confirm:'apply'})).rejects.toThrow()
  await service.refresh(race.id,0,p.digest)
  expect((await service.preview(race.id,0)).review).toMatchObject({status:'stale',warning:true})
})
it('D4 alteração de pedido ou base é corrida nova ligada ao histórico',async()=>{
  const r=await start()
  await launched()
  lanes.forEach(l=>l.finish())
  await ready(r)
  await service.discard(r.id)
  const body={projectId,...await raceBase(repo),lanes:choices,parentId:r.id,prompt:'outro pedido'}
  await expect(service.start({...body,parentId:'inexistente'})).rejects.toThrow()
  const next=await service.start(body)
  expect(next.id).not.toBe(r.id)
  expect(next).toMatchObject({parentId:r.id,comparable:false})
  expect(service.get(r.id).prompt).toBe(r.prompt)
})
it('D4 com quatro participantes conserva sucessos e exige ação para cada nova chamada',async ctx=>{
  await withRecipe('process.exit(1)',{...recipe,control:false})
  const pre=await service.prepare(projectId)
  if(pre.issue==='isolation')return ctx.skip()
  const r=await service.start({projectId,...await raceBase(repo),recipe:pre.recipe!.id,prompt:'igual',lanes:[...choices,...choices]})
  await expect.poll(()=>lanes.length).toBe(4)
  lanes.forEach((l,i)=>{l.emit('event',{kind:'init',sessionId:'four-'+i});l.finish(i===2)})
  await ready(r)
  const v=await checks(r.id)
  expect(v.lanes.filter(l=>l.status==='skipped')).toHaveLength(1)
  await service.retry(r.id,{attempt:v.id,recipe:v.recipe.id,lanes:[0,2],acceptCost:true})
  await expect.poll(()=>lanes.length).toBe(6)
  expect(lanes.slice(4).map(l=>l.opts.projectPath).sort()).toEqual([r.lanes[0].path,r.lanes[2].path].sort())
  lanes.slice(4).forEach(l=>l.finish())
  await ready(r)
  expect((await service.report(r.id)).lanes.map(l=>l.turns.length)).toEqual([1,0,1,0])
},20000)

it('D4 falha depois do patch conserva operação incerta consultável, sem segunda aplicação',async()=>{
  const r=await start()
  await launched()
  await writeFile(join(r.lanes[0].path,'base.txt'),'uma alteração')
  lanes.forEach(l=>l.finish())
  await ready(r)
  db.exec("CREATE TRIGGER lose_apply BEFORE UPDATE ON races WHEN NEW.status='applied' BEGIN SELECT RAISE(ABORT,'queda simulada'); END")
  await expect(service.choose(r.id,0,r.lanes[0].digest)).rejects.toThrow(/simulada/)
  const result=service.get(r.id)
  expect(result).toMatchObject({status:'uncertain',application:{lane:0,status:'uncertain',digest:r.lanes[0].digest}})
  expect(result.application!.id).toHaveLength(36)
  expect(await readFile(join(repo,'base.txt'),'utf8')).toBe('uma alteração')
  await expect(service.choose(r.id,0,r.lanes[0].digest)).rejects.toThrow()
  expect(raceStore(db).get(r.id)?.application).toEqual(result.application)
})
it('D4 sem intenção durável não aplica e sem recurso deixa o histórico disponível',async ctx=>{
  const {race,request}=await d4Race(ctx)
  const p=await service.preview(race.id,1)
  db.exec("CREATE TRIGGER lose_intent BEFORE UPDATE ON races WHEN NEW.status='applying' BEGIN SELECT RAISE(ABORT,'queda antes'); END")
  await expect(service.choose(race.id,1,p.digest,{proof:p.review!.proof,confirm:'override'})).rejects.toThrow(/queda antes/)
  expect(existsSync(join(repo,'falha'))).toBe(false)
  const saved=process.env.RACE_D4_DISABLE
  process.env.RACE_D4_DISABLE='1'
  try{
    await expect(service.repeat(race.id,request)).rejects.toThrow()
    await expect(service.retry(race.id,{...request,lanes:[1],acceptCost:true})).rejects.toThrow()
    expect((await service.report(race.id)).attempts).toHaveLength(1)
  }finally{if(saved===undefined)delete process.env.RACE_D4_DISABLE;else process.env.RACE_D4_DISABLE=saved}
})

it('D2 recuperação com pasta sem leitura não impede subir o app nem esquece a limpeza',async()=>{
  const r=await start();await launched();lanes.forEach(l=>l.finish());await ready(r)
  const id=crypto.randomUUID(),dir=join(tmpdir(),'claudinei-race-test-'+id),blocked=join(dir,'trava')
  await mkdir(blocked,{recursive:true});await writeFile(join(dir,'.owner'),id)
  await writeFile(join(blocked,'preso'),'x');await chmod(blocked,0)
  try{
    raceStore(db).saveValidation({id,raceId:r.id,lanes:[{status:'running'}]} as never)
    db.prepare('UPDATE race_validations SET owner=? WHERE id=?').run(2147483647,id)
    const {buildApp}=await import('../src/app.js')
    const {loadConfig}=await import('../src/config.js')
    const {createSessionManager}=await import('../src/claude/manager.js')
    const app=await buildApp({config:{...loadConfig({}),uploadsDir:join(root,'uploads')},db,manager:createSessionManager({db,broadcast:()=>{}})})
    try{
      await app.ready()
      expect(raceStore(db).lastValidation(r.id)?.finished).toBeTruthy()
      expect(existsSync(blocked)).toBe(true)
    }finally{await app.close()}
    await chmod(blocked,0o700)
    const next=createRaces({db,makeSession})
    try{expect(existsSync(dir)).toBe(false)}finally{await next.close()}
  }finally{await chmod(blocked,0o700).catch(()=>{});await rm(dir,{force:true,recursive:true})}
})
it('D2 erro ao apagar a área não prende a bateria e a nova limpeza é agendada',async ctx=>{
  const {race,finish}=await automatic(ctx,'setTimeout(()=>{},450)',{...recipe,control:false,limits:{...recipe.limits,timeMs:12000}})
  await finish()
  const get=()=>raceStore(db).lastValidation(race.id)
  await expect.poll(()=>get()?.lanes[0].status,{timeout:20000,interval:20}).toBe('running')
  const dir=join(tmpdir(),'claudinei-race-test-'+get()!.id),blocked=join(dir,'trava')
  await mkdir(blocked);await writeFile(join(blocked,'preso'),'x');await chmod(blocked,0)
  try{
    await expect.poll(()=>!!get()?.finished,{timeout:35000}).toBe(true)
    // finished já é durável. Aguarde também a saída da rotina de limpeza.
    await service.cancelValidation(race.id)
    expect(raceStore(db).pendingCleanup()).toContain(get()!.id)
    expect(get()?.lanes.map(c=>c.status)).toEqual(['passed','passed'])
    await service.validate(race.id)
    await chmod(blocked,0o700)
    await expect.poll(()=>existsSync(dir) || raceStore(db).pendingCleanup().some(id=>dir.endsWith(id)),{timeout:25000}).toBe(false)
  }finally{await chmod(blocked,0o700).catch(()=>{});await rm(dir,{force:true,recursive:true})}
},90000)
it('D2 uma remoção parcial do vencedor congela o verde e permite terminar a limpeza',async ctx=>{
  const {race,finish}=await automatic(ctx,'process.exit(0)',{...recipe,control:false})
  const path=race.lanes[0].path,locked=join(path,'ignorada')
  await writeFile(join(path,'.gitignore'),'ignorada/\n')
  await mkdir(locked);await writeFile(join(locked,'arquivo'),'x');await chmod(locked,0o555)
  try{
    await finish();await checks(race.id)
    const decided=await service.choose(race.id,0,race.lanes[0].digest,{proof:(await service.preview(race.id,0)).review!.proof,confirm:'apply'})
    expect(decided.cleanupError).toBeTruthy()
    const v=await service.validation(race.id)
    expect(v!.lanes[0].status).toBe('passed')
    expect(v!.lanes[0].copyRemoved).toBeFalsy()
    expect(v!.lanes[1].copyRemoved).toBe(true)
    await chmod(locked,0o700)
    expect((await service.discard(race.id)).cleanupError).toBeFalsy()
    expect(existsSync(path)).toBe(false)
    expect((await service.validation(race.id))!.lanes[0]).toMatchObject({status:'passed',copyRemoved:true})
  }finally{await chmod(locked,0o700).catch(()=>{})}
})
it.each([16,20,31])('D2 informa o mínimo do npm com %i processos',async processes=>{
  await withRecipe('',{...recipe,executable:'npm',args:['test'],limits:{...recipe.limits,processes}})
  expect((await service.prepare(projectId)).issue).toBe('npmProcesses')
})
it('D2 queda durante Testar não invalida uma revisão intacta',async ctx=>{
  const {race,finish}=await automatic(ctx,'process.exit(0)',{...recipe,control:false})
  await finish();await checks(race.id)
  race.status='running';race.lanes[0].status='running'
  race.lanes[0].turns=[{mode:'test',started:Date.now(),status:'running',prompt:'ver',tools:0}]
  raceStore(db).save(race)
  const next=createRaces({db,makeSession})
  try{expect((await next.validation(race.id))!.lanes[0].status).toBe('passed')}finally{await next.close()}
})

it('D2 não apaga arquivos de uma cópia com registro bloqueado',async()=>{
  const r=await start();await launched();lanes.forEach(l=>l.finish());await ready(r)
  const path=r.lanes[0].path
  await git(repo,['worktree','lock',path])
  expect((await service.discard(r.id)).cleanupError).toBeTruthy()
  expect(await readFile(join(path,'base.txt'),'utf8')).toBe('base\n')
  await git(repo,['worktree','unlock',path])
  expect((await service.discard(r.id)).cleanupError).toBeUndefined()
})
it('D2 diferencia os motivos do ambiente e não roda filtros novos no git add',async ctx=>{
  const {vi}=await import('vitest')
  const iso=await import('../src/race/isolation.js'),api=await import('../src/checkpoint/git.js')
  const {race,finish}=await automatic(ctx,'process.exit(0)')
  const run=vi.spyOn(iso,'queuedRun')
  for(const reason of ['cleanup','node','npm'])run.mockResolvedValueOnce({status:'unavailable',reason,output:''})
  try{
    await finish()
    const v=await checks(race.id)
    expect([v.control,...v.lanes].map(c=>c?.reason)).toEqual(['cleanup','node','npm'])
  }finally{run.mockRestore()}
  await git(repo,['config','filter.alterado.clean','cat'])
  const add=vi.spyOn(api,'git')
  try{
    await expect(service.refresh(race.id,0,race.lanes[0].digest)).rejects.toThrow('filters')
    expect(add.mock.calls.some(([,args])=>args.includes('add'))).toBe(false)
  }finally{add.mockRestore()}
})
for(const kind of ['modo','vínculo'])it('D2 confere '+kind+' da solução antes do comando',async ctx=>{
  const {vi}=await import('vitest')
  const iso=await import('../src/race/isolation.js')
  const {race,finish}=await automatic(ctx,'process.exit(0)',{...recipe,control:false})
  const spy=vi.spyOn(iso,'queuedRun').mockImplementation(async(input,cmd,limits,signal,verify)=>{
    const file=join(input.solution,'base.txt')
    if(kind==='modo')await chmod(file,0o755)
    else await link(file,join(root,crypto.randomUUID()))
    await verify!()
    return {status:'ok',output:''}
  })
  try{await finish();expect((await checks(race.id)).lanes[0]).toMatchObject({status:'unavailable',reason:'tree'})}
  finally{spy.mockRestore()}
})

it('D4 sem isolamento o resultado permanece aplicável e a receita é reconferida pelo Git',async ctx=>{
  const {race}=await d4Race(ctx)
  const {vi}=await import('vitest')
  vi.stubEnv('RACE_D0_DISABLE','1')
  const before=await service.preview(race.id,0)
  const iso=vi.spyOn(await import('../src/race/isolation.js'),'isolationProbe')
  try{
    const pick=()=>service.choose(race.id,0,before.digest,{proof:before.review!.proof,confirm:'apply'})
    const seal=raceStore(db).seal(race.id)
    db.prepare("UPDATE race_references SET data='{}' WHERE race_id=?").run(race.id)
    await expect(pick()).rejects.toThrow(/receita/i)
    db.prepare('UPDATE race_references SET data=? WHERE race_id=?').run(seal,race.id)
    expect((await pick()).status).toBe('applied')
    expect(iso).not.toHaveBeenCalled()
  }finally{iso.mockRestore();vi.unstubAllEnvs()}
})
it('D4 sem teste anterior, mesmo após interrupção, fixa a alteração aprovada e guarda a anterior',async ctx=>{
  const {race}=await automatic(ctx,'process.exit(1)')
  lanes.forEach((l,i)=>{l.emit('event',{kind:'init',sessionId:'s'+i});l.finish(true)})
  await ready(race)
  const digest=race.lanes[0].digest
  await writeFile(join(race.lanes[0].path,'extra'),'antes')
  const payload={lanes:[0],recipe:race.recipe!.id,acceptCost:true}
  await expect(service.retry(race.id,payload)).rejects.toThrow()
  const data=await service.comparison(race.id)
  expect(data.retryChanges?.[0]).toBeTruthy()
  const {vi}=await import('vitest')
  vi.stubEnv('RACE_D0_DISABLE','1')
  try{
    await writeFile(join(race.lanes[0].path,'extra'),'depois')
    await expect(service.retry(race.id,{...payload,changes:data.retryChanges})).rejects.toThrow()
    await service.retry(race.id,{...payload,changes:(await service.comparison(race.id)).retryChanges})
    await expect.poll(()=>lanes.length).toBe(3)
    expect(service.get(race.id).lanes[0].digest).not.toBe(digest)
    expect(raceStore(db).revisions(race.id,0)).toContain(digest)
    lanes[2].finish(true)
    await ready(race)
    const l=service.get(race.id).lanes[0]
    await service.refresh(race.id,0,l.digest)
    expect(service.get(race.id).lanes[0].status).toBe('failed')
  }finally{vi.unstubAllEnvs()}
})
it('D4 reabre intenção incerta e confere binário, inclusão, remoção, mistura e decisão repetida',async()=>{
  const r=await start();await launched()
  const file=join(r.lanes[0].path,'extra')
  await writeFile(file,Buffer.from([0,1,254]));await rm(join(r.lanes[0].path,'outro.txt'))
  await writeFile(join(r.lanes[0].path,'base.txt'),'fim')
  lanes.forEach(l=>l.finish());await ready(r)
  const original=service.get(r.id)
  original.status='applying';original.winner=0
  original.application={id:'unnica',status:'applying',confirm:'apply',lane:0,digest:original.lanes[0].digest!,at:1}
  raceStore(db).save(original)
  const next=createRaces({db,makeSession})
  try{
    expect(next.get(r.id).application?.status).toBe('uncertain')
    const measure=()=>next.inspectApplication(r.id)
    const resolve=(result:string,id='unnica')=>next.resolveApplication(r.id,{id,result})
    expect((await measure()).counts).toEqual({base:3,solution:0,other:0})
    await writeFile(join(repo,'extra'),await readFile(file));await writeFile(join(repo,'base.txt'),'diferente')
    expect((await measure()).counts).toEqual({base:1,solution:1,other:1})
    for(const method of ['base','solution'])await expect(resolve(method)).rejects.toThrow()
    await rm(join(repo,'extra'));await writeFile(join(repo,'base.txt'),'base\n')
    await expect(resolve('base','outra')).rejects.toThrow()
    expect((await resolve('base')).status).toBe('ready')
    expect(existsSync(file)).toBe(true)
    db.exec("CREATE TRIGGER lost BEFORE UPDATE ON races WHEN NEW.status='applied' BEGIN SELECT RAISE(ABORT,'queda'); END")
    await expect(next.choose(r.id,0,original.lanes[0].digest)).rejects.toThrow()
    db.exec('DROP TRIGGER lost')
    expect((await measure()).counts).toEqual({base:0,solution:3,other:0})
    const op=next.get(r.id).application!.id
    await writeFile(join(repo,'extra'),'nova alteração')
    await expect(resolve('solution',op)).rejects.toThrow()
    await writeFile(join(repo,'extra'),await readFile(file))
    expect((await resolve('solution',op)).status).toBe('applied')
    expect(next.get(r.id).applicationDecisions?.map(d=>[d.id,d.result])).toEqual([['unnica','base'],[op,'solution']])
    await expect(resolve('solution',op)).rejects.toThrow()
    expect(existsSync(file)).toBe(false)
  }finally{await next.close()}
})
it('D4 recusa gitlink novo sem apagar a cópia nem gravar aplicação',async()=>{
  const r=await start();await launched()
  const nested=join(r.lanes[0].path,'mod')
  await git(repo,['clone','-q','--local',repo,nested])
  lanes.forEach(l=>l.finish());await ready(r)
  await expect(service.choose(r.id,0,r.lanes[0].digest)).rejects.toThrow(/submódulo/i)
  expect(existsSync(nested)).toBe(true)
  expect(service.get(r.id).application).toBeUndefined()
})
it('D4 aplicação avisa qual arquivo novo já existia no projeto',async()=>{
  const r=await start();await launched()
  await writeFile(join(r.lanes[0].path,'com espaço'),'novo')
  lanes.forEach(l=>l.finish());await ready(r)
  await writeFile(join(repo,'com espaço'),'original')
  await expect(service.choose(r.id,0,r.lanes[0].digest)).rejects.toMatchObject({code:'race_untracked',params:{path:'com espaço'}})
  expect(await readFile(join(repo,'com espaço'),'utf8')).toBe('original')
})

it('D4 validar continua disponível com a repetição desligada, escolher espera e não cancela',async ctx=>{
  const {race,request}=await d4Race(ctx)
  const {vi}=await import('vitest')
  vi.stubEnv('RACE_D4_DISABLE','1')
  try{
    const run=await service.validateCurrent(race.id,request)
    const preview=await service.preview(race.id,1)
    expect(preview.review?.validating).toBe(true)
    await expect(service.choose(race.id,1,preview.digest,{proof:preview.review!.proof,confirm:'override'})).rejects.toThrow(/testes/)
    expect((await checks(race.id)).id).toBe(run.id)
    expect((await service.comparison(race.id)).actionsDisabled).toBe(true)
  }finally{vi.unstubAllEnvs()}
})
it('D4 repetir e retomar conferem terminal, base e cópia atual',async ctx=>{
  const tm=createTerminalManager({ptyFactory(){
    let end=(_: {exitCode:number})=>{}
    return {onData(){},onExit(cb){end=cb},write(){},resize(){},kill(){end({exitCode:0})}}
  }})
  await service.close()
  service=createRaces({db,makeSession,terminalManager:tm})
  const {race,request}=await d4Race(ctx)
  const retry=()=>service.retry(race.id,{...request,acceptCost:true,lanes:[1]})
  await service.openShell(race.id,1)
  await expect(retry()).rejects.toThrow()
  await expect(service.repeat(race.id,request)).rejects.toThrow()
  await service.endShell(race.id,1)
  await writeFile(join(race.lanes[1].path,'falha'),'edição')
  await expect(retry()).rejects.toThrow(/cópia mudou/)
  const changes=(await service.comparison(race.id)).retryChanges
  expect(changes?.[1]).toBeTruthy()
  await git(repo,['commit','--allow-empty','-qm','outra base'])
  await expect(service.retry(race.id,{...request,acceptCost:true,lanes:[1],changes})).rejects.toThrow()
  expect(lanes).toHaveLength(2)
})
for(const kind of ['projeto','tentativa','origem'])it('D4 reconfere '+kind+' imediatamente antes da intenção',async ctx=>{
  const {race}=await d4Race(ctx)
  const p=await service.preview(race.id,1)
  const {vi}=await import('vitest'),api=await import('../src/checkpoint/git.js')
  const real=api.git
  let hit=false
  const spy=vi.spyOn(api,'git').mockImplementation(async(cwd,args,opts)=>{
    const res=await real(cwd,args,opts)
    if(args.includes('apply')&&args.includes('--check')){
      hit=true
      if(kind==='origem')await real(repo,['commit','--allow-empty','-qm','mudou'])
      if(kind==='projeto')db.prepare('UPDATE projects SET path=? WHERE id=?').run(root,projectId)
      if(kind==='tentativa'){
        const st=raceStore(db)
        st.saveValidation({...st.lastValidation(race.id)!,id:crypto.randomUUID()})
      }
    }
    return res
  })
  try{
    await expect(service.choose(race.id,1,p.digest,{proof:p.review!.proof,confirm:'override'})).rejects.toThrow()
    expect(hit).toBe(true)
    expect(service.get(race.id).application).toBeUndefined()
    expect(existsSync(join(repo,'falha'))).toBe(false)
  }finally{spy.mockRestore()}
})
it('D4 a corrida de origem precisa estar encerrada e pertencer ao projeto, mesmo com o mesmo pedido',async ctx=>{
  const {race}=await d4Race(ctx)
  const input={projectId,...await raceBase(repo),prompt:race.prompt,parentId:race.id,lanes:choices}
  const saved=raceStore(db)
  const other={...race,id:crypto.randomUUID(),status:'discarded' as const,projectId:projectId+1}
  saved.save(other)
  await service.discard(race.id)
  await expect(service.start({...input,parentId:other.id})).rejects.toThrow()
  const next=await service.start(input)
  expect(next.comparable).toBe(false)
  await expect.poll(()=>lanes.length).toBe(4)
  lanes.slice(2).forEach(p=>p.finish());await ready(next)
  await service.discard(next.id)
  await git(repo,['commit','--allow-empty','-qm','nova base'])
  expect((await service.start({...input,...await raceBase(repo),parentId:next.id})).comparable).toBe(false)
})

it.each(['arquivo-pasta','pasta-arquivo','link-pasta','pasta-link','bytes','local'])('D4 aplica a transição da base e preserva dados locais · %s',async kind=>{
  const raw=(path:string)=>Buffer.concat([Buffer.from(path+'/'),Buffer.from([0xff])])
  const cfg=join(repo,'cfg')
  if(kind==='link-pasta')await symlink('.',cfg)
  else if(kind==='arquivo-pasta')await writeFile(cfg,'base')
  else if(kind!=='bytes'){await mkdir(cfg);await writeFile(join(cfg,'a'),'base')}
  await git(repo,['add','.']);await git(repo,['commit','--allow-empty','-qm','base'])
  const r=await start();await launched()
  const path=r.lanes[0].path,dest=join(path,'cfg')
  await rm(dest,{force:true,recursive:true})
  if(kind==='bytes')await writeFile(raw(path),'solução')
  else if(kind==='pasta-link')await symlink('outro.txt',dest)
  else if(kind==='pasta-arquivo'||kind==='local')await writeFile(dest,'solução')
  else{await mkdir(dest);await writeFile(join(dest,'a'),'solução')}
  lanes.forEach(l=>l.finish());await ready(r)
  if(kind==='local'){
    await writeFile(join(cfg,'intacto'),'local')
    await expect(service.choose(r.id,0,r.lanes[0].digest)).rejects.toThrow()
    expect(await readFile(join(cfg,'intacto'),'utf8')).toBe('local')
    return
  }
  expect((await service.choose(r.id,0,r.lanes[0].digest)).status).toBe('applied')
  const file=kind==='bytes'?raw(repo):kind.endsWith('-pasta')?join(cfg,'a'):cfg
  expect(await readFile(file,'utf8')).toBe(kind==='pasta-link'?'antes\n':'solução')
})

async function uncertainFiles(change:(path:string)=>Promise<void>){
  const r=await start();await launched()
  await change(r.lanes[0].path)
  lanes.forEach(l=>l.finish());await ready(r)
  const saved=service.get(r.id)
  saved.status='uncertain';saved.winner=0
  saved.application={id:'pendente',status:'uncertain',confirm:'apply',lane:0,digest:saved.lanes[0].digest!,at:1}
  raceStore(db).save(saved)
  return {inspect:()=>service.inspectApplication(r.id),resolve:()=>service.resolveApplication(r.id,{id:'pendente',result:'solution'})}
}
it.each(['autocrlf','atributo','filtro'])('D4 compara com os fins de linha do Git sem executar filtro externo · %s',async kind=>{
  if(kind==='autocrlf')await git(repo,['config','core.autocrlf','true'])
  else{
    await writeFile(join(repo,'.gitattributes'),'*.txt text eol=crlf'+(kind==='filtro'?' filter=externo':'')+'\n')
    await git(repo,['add','.']);await git(repo,['commit','-qm','atributo'])
  }
  const {inspect}=await uncertainFiles(dir=>writeFile(join(dir,'base.txt'),'fim\n'))
  await writeFile(join(repo,'base.txt'),'fim\r\n')
  if(kind==='filtro'){
    await git(repo,['config','filter.externo.clean','touch executado; cat'])
    await expect(inspect()).rejects.toMatchObject({code:'race_external_filter'})
    expect(existsSync(join(repo,'executado'))).toBe(false)
  }else expect((await inspect()).counts.solution).toBe(1)
})
it('D4 confere HEAD, ordena divergências e mantém o histórico da decisão',async()=>{
  const {inspect,resolve}=await uncertainFiles(async dir=>{
    await chmod(join(dir,'base.txt'),0o755)
    await symlink('base.txt',join(dir,'link'))
    await mkdir(join(dir,'p'));await writeFile(join(dir,'p','outro.txt'),'antes\n')
  })
  await symlink('outro.txt',join(repo,'link'));await symlink('.',join(repo,'p'))
  const evidence=await inspect()
  expect(evidence.counts).toEqual({base:1,other:2,solution:0})
  expect(evidence.files.map(f=>f.path)).toEqual(['link','p/outro.txt','base.txt'])
  await chmod(join(repo,'base.txt'),0o755)
  await rm(join(repo,'link'));await symlink('base.txt',join(repo,'link'))
  await rm(join(repo,'p'));await mkdir(join(repo,'p'));await writeFile(join(repo,'p','outro.txt'),'antes\n')
  expect((await inspect()).counts.solution).toBe(3)
  await git(repo,['commit','--allow-empty','-qm','outro'])
  await expect(inspect()).rejects.toMatchObject({code:'race_origin_head'})
  await expect(resolve()).rejects.toThrow()
})
it('D4 um arquivo substituído durante a leitura não comprova a aplicação',async()=>{
  const {inspect}=await uncertainFiles(dir=>writeFile(join(dir,'base.txt'),'fim'))
  const {vi}=await import('vitest')
  const api=await import('../src/checkpoint/git.js')
  const file=join(repo,'base.txt')
  await writeFile(file,'fim')
  const gitOriginal=api.git
  const spy=vi.spyOn(api,'git').mockImplementation(async(cwd,args,opts)=>{
    const out=await gitOriginal(cwd,args,opts)
    if(args.includes('hash-object')){await rm(file);await writeFile(file,'xyz')}
    return out
  })
  try{expect((await inspect()).counts.other).toBe(1)}finally{spy.mockRestore()}
})
it('D4 fixa a revisão anterior desde a criação da repetição e exige aviso de referência',async ctx=>{
  const {race,finish}=await automatic(ctx,'process.exit(0)')
  await writeFile(join(race.lanes[0].path,'.claudinei','race.json'),'{}')
  await finish()
  const first=await checks(race.id)
  const review=(await service.preview(race.id,0)).review!
  expect(review).toMatchObject({warning:true,references:true,status:'passed'})
  await expect(service.choose(race.id,0,race.lanes[0].digest,{proof:review.proof,confirm:'apply'})).rejects.toThrow()
  const next=await service.repeat(race.id,{attempt:first.id,recipe:first.recipe.id})
  expect(next.lanes[0]).toMatchObject({tree:first.lanes[0].tree,head:first.lanes[0].head,digest:first.lanes[0].digest})
},20000)


it('D2 a prévia distingue Node ausente e a validação grava a versão do verificador',async ctx=>{
  const {vi}=await import('vitest')
  const iso=await import('../src/race/isolation.js')
  const {race,finish}=await automatic(ctx,'process.exit(0)')
  const probe=vi.spyOn(iso,'isolationProbe').mockResolvedValueOnce({available:false,reason:'node'})
  const run=vi.spyOn(iso,'queuedRun').mockResolvedValue({status:'ok',runtime:'v24.98.1',output:''})
  try{
    expect((await service.prepare(projectId)).issue).toBe('node')
    await finish();await checks(race.id)
    expect(raceStore(db).lastValidation(race.id)?.runtime).toBe('v24.98.1')
    await rm(race.lanes[1].path,{recursive:true})
    await service.discard(race.id)
    expect(service.get(race.id).lanes[1].copyRemoved).toBe(true)
  }finally{probe.mockRestore();run.mockRestore()}
},30000)

import {numberSession} from './helpers/acp-number.js'
it('Race permite corrigir uma resposta ACP fora do intervalo',async()=>{
  await service.close()
  service=createRaces({db,makeSession:(_,opts)=>numberSession(opts)})
  const race=await start()
  await expect.poll(()=>race.lanes.every(l=>!!l.question),{timeout:4000}).toBe(true)
  for(const [i,lane] of race.lanes.entries()){
    const pending=lane.question!
    const answer=(text:string)=>service.answer(race.id,i,{requestId:pending.toolUseId,answers:{[pending.questions[0].question]:text}})
    expect(()=>answer('0')).toThrow(/intervalo/)
    answer('2')
  }
  await ready(race)
  expect(race.lanes.every(l=>l.status==='completed')).toBe(true)
})
