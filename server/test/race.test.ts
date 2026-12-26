import { DICTATION_NOTE } from '../../shared/speech.js'
import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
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
      '/api/races/id/lanes/0/archive',
      '/api/races/id/lanes/0/messages',
    ]) {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(403)
    }
    for (const url of [
      '/api/races',
      '/api/races/id/stop',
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
  const report = await reopened.report(r.id)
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
