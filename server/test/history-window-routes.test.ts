import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildApp } from '../src/app.js'
import { createAuthService } from '../src/auth/index.js'
import { createSessionManager } from '../src/claude/manager.js'
import { loadConfig } from '../src/config.js'
import { openDb, type Db } from '../src/db.js'
import { getEngine } from '../src/engine/index.js'
import { transcriptPath } from '../src/history.js'
import { createProjectsService } from '../src/projects.js'
import { ag, linha, op, texto } from './helpers/transcript.js'

let db: Db
let app: Awaited<ReturnType<typeof buildApp>>
let root: string
let file: string
let now: number
let auth: ReturnType<typeof createAuthService>
let project: number
const base = '/api/sessions/s/history/window?engineSessionId=sid&'
const jump = base + 'field=text&pos=0'
const search = '/api/sessions/s/search?q=alvo'
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'api-window-'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', root)
  vi.stubEnv('CODEX_HOME', root)
  vi.stubEnv('CLAUDINEI_OPENCODE_BIN', join(root, 'opencode'))
  file = transcriptPath(root, root, 'sid')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, texto([op(1, 'alvo'), ag(2, 'ação 🎯'), op(3, 'fim')]))
  db = openDb(':memory:')
  now = Date.parse('2026-09-07T09:59:59Z')
  auth = createAuthService({ db, now: () => now })
  const manager = createSessionManager({ db, broadcast: () => {} })
  app = await buildApp({ config: loadConfig({ CLAUDE_CONFIG_DIR: root }), db, manager, auth })
  project = createProjectsService(db).create({ name: 'proj', path: root }).id
  db.prepare("INSERT INTO sessions (local_id, project_id, status, claude_session_id) VALUES ('s', ?, 'stopped', 'sid')").run(project)
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await app.close()
  db.close()
  rmSync(root, { recursive: true, force: true })
})

it('refaz o salto com o bloco que a busca identificou e acusa marca ambígua', async () => {
  const message = { role: 'assistant', content: [{ type: 'thinking', thinking: 'privado' },
    { type: 'text', text: 'alvo' }, { type: 'text', text: 'alvo' }] }
  writeFileSync(file, texto([linha(1, { type: 'assistant', message }), ag(2, 'meio'), op(3, 'fim')]))
  const slice = (await app.inject(search)).json()
  expect(slice).toMatchObject({ engineSessionId: 'sid', unit: 'byte', direct: true,
    hits: [{ eventIndex: 0, blockIndex: 2 }, { eventIndex: 0, blockIndex: 1 }] })
  expect(slice.generation).toMatch(/^[a-f0-9-]{36}$/)
  expect((await app.inject(jump)).json().status).toBe('ambiguous')
  const exact = jump + '&limit=1&generation=' + slice.generation + '&eventIndex=0&blockIndex='
  const around = (await app.inject(exact + '2')).json()
  expect(around.target).toMatchObject({ localId: 's', eventIndex: 0, blockIndex: 2, generation: slice.generation })
  expect(around.events).toHaveLength(2)
  const next = (await app.inject(base + 'direction=after&pos=' + around.next + '&generation=' + slice.generation)).json()
  expect(next.events).toHaveLength(1)
  expect(next.next).toBeNull()
  expect((await app.inject(exact + '0')).json().reason).toBe('target_missing')
  expect((await app.inject(exact + '3')).json().reason).toBe('target_missing')
  appendFileSync(file, texto([ag(4, 'mais')]))
  expect((await app.inject(exact + '2')).json().generation).toBe(slice.generation)
  writeFileSync(file, texto([op(1, 'outra')]))
  expect((await app.inject(exact + '2')).json().status).toBe('stale')
})

it('rejeita caminhos e coordenadas inválidas, mudança de conversa e ramo pendente', async () => {
  for (const suffix of ['&file=x', '&path=abc', '&pos=1', '&limit=101', '&limit=0', '&eventIndex=0', '&direction=after']) {
    expect((await app.inject(jump + suffix)).statusCode, suffix).toBe(400)
  }
  expect((await app.inject(base + 'field=text&pos=1')).statusCode).toBe(400)
  expect((await app.inject(base + 'field=text&pos=9007199254740992')).statusCode).toBe(400)
  expect((await app.inject(jump.replace('sid', 'outro'))).json().status).toBe('stale')
  const fork = { engine: 'claude', sourceId: 'sid', cut: null, cutAt: null, previewBefore: Buffer.byteLength(texto([op(1, 'alvo')])) }
  db.prepare("UPDATE sessions SET claude_session_id=NULL, fork_source=? WHERE local_id='s'").run(JSON.stringify(fork))
  expect((await app.inject('/api/sessions/s/history')).json().events).toHaveLength(1)
  expect((await app.inject(jump)).json()).toMatchObject({ status: 'unavailable', reason: 'fork_pending', events: [] })
})

it('barra telefone sem JWT, outro projeto e revogação durante a leitura', async () => {
  auth.users.create({ username: 'admin', password: 'teste-1234', isAdmin: true })
  const user = auth.users.create({ username: 'teste', password: 'teste-1234', projectIds: [] })
  const request = () => app.inject({ method: 'GET', url: jump, headers: {
    authorization: 'Bearer ' + auth.tokens.signUser(user.id, auth.users.tokenVersion(user.id)!),
  } })
  expect((await app.inject({ method: 'GET', url: jump, headers: { authorization: 'Bearer phone-grant' } })).statusCode).toBe(401)
  expect((await request()).statusCode).toBe(403)
  auth.users.update(user.id, { projectIds: [project] })
  expect((await request()).statusCode).toBe(200)
  const engine = getEngine('claude')
  const load = engine.historyWindow
  if (typeof load !== 'function') throw new Error('sem leitor')
  engine.historyWindow = (path, id) => {
    auth.users.update(user.id, { projectIds: [] })
    return load(path, id)
  }
  try { expect((await request()).statusCode).toBe(403) }
  finally { engine.historyWindow = load }
})

it('detecta outro rollout do mesmo thread mesmo se o anterior continua acessível', async () => {
  db.prepare("UPDATE sessions SET engine='codex' WHERE local_id='s'").run()
  const dir = join(root, 'sessions')
  mkdirSync(dir)
  const row = JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text: 'alvo' }] } })
  writeFileSync(join(dir, 'rollout-sid.jsonl'), row)
  const slice = (await app.inject(search)).json()
  expect(slice.generation).toBeTruthy()
  const newer = join(dir, 'rollout-sid_new.jsonl')
  writeFileSync(newer, row + '\n' + row)
  utimesSync(newer, new Date(), new Date(Date.now() + 30000))
  expect((await app.inject(jump + '&generation=' + slice.generation)).json().status).toBe('stale')
})

it('OpenCode usa o índice, anuncia o custo e só exporta uma vez por pedido', async () => {
  db.prepare("UPDATE sessions SET engine='opencode' WHERE local_id='s'").run()
  const exportFile = join(root, 'export.json')
  const messages = Array.from({ length: 10000 }, (_, i) =>
    ({ role: 'user', parts: [{ type: 'text', text: 'alvo ' + i }] }))
  const body = JSON.stringify({ messages })
  writeFileSync(exportFile, body)
  const cli = join(root, 'opencode')
  writeFileSync(cli, '#!/bin/sh\nif [ "$1" = --version ]; then echo 1.0.0; exit; fi\necho "$1" >> "' + root + '/calls"\ncat "' + exportFile + '"\n', { mode: 0o700 })
  const slice = (await app.inject(search + '%205000')).json()
  expect(slice).toMatchObject({ direct: false, unit: 'index', hits: [{ pos: 5000 }] })
  const url = base + 'field=text&pos=5000&generation=' + slice.generation
  const start = performance.now()
  const res = await app.inject(url)
  console.log('OpenCode simulado', Buffer.byteLength(body), 'bytes exportados', res.rawPayload.length, 'bytes HTTP', performance.now() - start, 'ms')
  expect(res.json()).toMatchObject({ direct: false, cost: 'full_export', target: { pos: 5000, unit: 'index' } })
  expect(res.json().events).toHaveLength(201)
  const { readFileSync } = await import('node:fs')
  expect(readFileSync(join(root, 'calls'), 'utf8').trim().split('\n').filter(s => s === 'export')).toHaveLength(2)
  messages[0].parts[0].text = 'trocado'
  writeFileSync(exportFile, JSON.stringify({ messages }))
  expect((await app.inject(url)).json().status).toBe('stale')
  writeFileSync(exportFile, '{"messages":[')
  expect((await app.inject(jump)).json()).toMatchObject({ status: 'unavailable', reason: 'read_failed' })
  writeFileSync(exportFile, '{"messages":[]}')
  expect((await app.inject(jump)).json().status).toBe('empty')
})

it('descarta os eventos se a sessão muda enquanto a leitura está em andamento', async () => {
  const engine = getEngine('claude')
  const load = engine.historyWindow
  if (typeof load !== 'function') throw new Error('sem leitor')
  engine.historyWindow = (path, id) => {
    db.prepare("UPDATE sessions SET claude_session_id='outra' WHERE local_id='s'").run()
    return load(path, id)
  }
  try {
    expect((await app.inject(jump)).json()).toMatchObject({ status: 'stale', reason: 'conversation_changed', events: [] })
  } finally { engine.historyWindow = load }
})

it('recusa a resposta quando o horário termina durante a leitura, ainda com o mesmo projeto', async () => {
  auth.users.create({ username: 'admin', password: 'teste-1234', isAdmin: true })
  const user = auth.users.create({ username: 'horario', password: 'teste-1234', projectIds: [project],
    accessHours: { timeZone: 'UTC', windows: [{ days: [1], start: '09:00', end: '10:00' }] } })
  const authorization = 'Bearer ' + auth.tokens.signUser(user.id, auth.users.tokenVersion(user.id)!)
  const engine = getEngine('claude')
  const load = engine.historyWindow
  if (typeof load !== 'function') throw new Error('sem leitor')
  engine.historyWindow = (path, id) => {
    now = Date.parse('2026-09-07T10:00:00Z')
    return load(path, id)
  }
  try {
    const reply = await app.inject({ method: 'GET', url: jump, headers: { authorization } })
    expect(reply.statusCode).toBe(403)
    expect(reply.json()).toEqual({ error: 'access_revoked' })
  } finally { engine.historyWindow = load }
})

it('continua via HTTP no byte em que o orçamento de procura acabou, sem aceitar o byte como alvo', async () => {
  db.prepare("UPDATE sessions SET engine='codex' WHERE local_id='s'").run()
  const dir = join(root, 'sessions')
  mkdirSync(dir)
  const rollout = join(dir, 'rollout-sid.jsonl')
  const row = JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text: 'fim' }] } })
  const { truncateSync } = await import('node:fs')
  writeFileSync(rollout, '')
  const budget = 64 * 1024 * 1024
  truncateSync(rollout, budget + 79)
  appendFileSync(rollout, '\n' + row)
  const page = (await app.inject(jump)).json()
  expect(page).toMatchObject({ status: 'ok', previous: null, next: budget,
    omittedLines: [{ pos: 0, bytes: budget, partial: true }], events: [] })
  const cursor = base + 'pos=' + page.next + '&generation=' + page.generation
  expect((await app.inject(cursor + '&field=text')).statusCode).toBe(400)
  const after = (await app.inject(cursor + '&direction=after')).json()
  expect(after).toMatchObject({ status: 'ok', previous: budget, next: null,
    omittedLines: [{ pos: budget, bytes: 80, partial: true }], events: [{ pos: budget + 80 }] })
})
