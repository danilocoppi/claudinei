import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, type Db } from '../src/db.js'
import { registerReviews } from '../src/routes/reviews.js'
import { registerBranchRoutes } from '../src/routes/branch.js'
import { contextMap } from '../src/files/context-map.js'
import { sanitizeAppearance } from '../src/prefs.js'
import { lastClosed, recordLink } from '../src/branch/lineage.js'

describe('revisão de entrega', () => {
  let db: Db
  let app: FastifyInstance
  let actor = 1
  let projects = [1]
  const url = '/api/deliveries/2/review'
  const payload = {
    criterion: 'funciona',
    evidence: 'teste',
    capture: '',
    attempts: [1, 1, 2],
    state: 'accepted',
    version: 0,
  }
  beforeEach(() => {
    actor = 1
    projects = [1]
    db = openDb(':memory:')
    db.exec(`
      INSERT INTO projects (id, name, path) VALUES (1,'A','/a'), (2,'B','/b');
      INSERT INTO undo_turns (local_id, project_id, engine, origin, ended_at, snapshot, usage_json) VALUES
        ('a',1,'codex','user',datetime('now'),'ok','{"tokens":80,"costUsd":0.25}'),
        ('a',1,'codex','user',datetime('now'),'ok','{"tokens":120}'),
        ('b',2,'codex','user',datetime('now'),'ok',NULL),
        ('a',1,'codex','user',NULL,'ok',NULL);
      INSERT INTO tasks (from_project_id, to_project_id, description, root_task_id, origin_turn, spent_tokens) VALUES
        (1,1,'root',1,2,10), (1,2,'child',1,NULL,55);
    `)
    app = Fastify()
    app.addHook('onRequest', async (req) => {
      req.authUser = { kind: 'user', id: actor, username: 'operator', isAdmin: false, projectIds: projects }
    })
    registerReviews(app, db)
    registerBranchRoutes(app, { db, branch: {} as never })
  })
  afterEach(async () => {
    await app.close()
    db.close()
  })
  it('memória por usuário e projeto, com origem, validade e remoção por versão', async () => {
    const search = '/api/projects/1/decisions?q=teste%20a.ts'
    db.exec(`UPDATE undo_turns SET declared='["a.ts"]' WHERE id=2`)
    await app.inject({ method: 'PUT', url, payload })
    const result = (await app.inject(search)).json()
    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({ id: 2, files: ['a.ts'], criterion: 'funciona' })
    expect(result[0]).not.toHaveProperty('capture')
    actor = 2
    expect((await app.inject(search)).json()).toEqual([])
    actor = 1
    projects = []
    expect((await app.inject(search)).statusCode).toBe(404)
    projects = [1]
    db.exec(`UPDATE undo_turns SET ended_at=datetime('now','-100 days') WHERE id=2`)
    expect((await app.inject(search)).json()).toEqual([])
    expect((await app.inject(search + '&days=all')).json()).toHaveLength(1)
    expect(
      (await app.inject({ method: 'DELETE', url: '/api/deliveries/2/decision', payload: { version: 1 } })).statusCode,
    ).toBe(204)
    expect((await app.inject(search + '&days=all')).json()).toEqual([])
    await app.inject({ method: 'PUT', url, payload: { ...payload, version: 1, criterion: 'corrigido' } })
    expect((await app.inject(search + '&days=all')).json()[0].criterion).toBe('corrigido')
  })
  it('soma tentativas únicas e delegações autorizadas com cobertura de medições', async () => {
    const r = await app.inject({ method: 'PUT', url, payload })
    expect(r.statusCode).toBe(200)
    expect(r.json()).toMatchObject({
      tokens: 210,
      measured: 3,
      parts: 3,
      usd: 0.25,
      priced: 1,
      attempts: [1],
      version: 1,
    })
    projects.push(2)
    expect((await app.inject(url)).json()).toMatchObject({ tokens: 265, parts: 4 })
  })
  it('protege revisões por usuário e detecta atualização concorrente e reabertura', async () => {
    await app.inject({ method: 'PUT', url, payload })
    expect((await app.inject({ method: 'PUT', url, payload })).statusCode).toBe(409)
    const next = await app.inject({
      method: 'PUT',
      url,
      payload: { ...payload, state: 'reopened', version: 1 },
    })
    expect(next.json().reopened).toBe(1)
    actor = 2
    expect((await app.inject(url)).json()).toMatchObject({ criterion: '', version: 0, attempts: [] })
    projects = []
    expect((await app.inject(url)).statusCode).toBe(404)
  })
  it('recusa tentativas de outra sessão, captura inválida e turno em curso', async () => {
    for (const patch of [{ attempts: [3] }, { capture: 'data:text/html;base64,eA==' }]) {
      expect((await app.inject({ method: 'PUT', url, payload: { ...payload, ...patch } })).statusCode).toBe(400)
    }
    expect((await app.inject('/api/deliveries/4/review')).statusCode).toBe(404)
  })
  it('só expõe o vínculo quando ambos os projetos estão visíveis', async () => {
    const turn = lastClosed(db, 'a', 1)
    db.exec("UPDATE undo_turns SET ended_at=datetime('now') WHERE id=4")
    recordLink(db, 'a', 'b', 'fork', 1, 2, turn)
    const links = '/api/conversation-links'
    expect((await app.inject(links)).json()).toEqual([])
    projects.push(2)
    expect((await app.inject(links)).json()).toMatchObject([{ kind: 'fork', parent: 'a', child: 'b', turn: 2 }])
    db.exec('DELETE FROM projects WHERE id=2')
    expect((await app.inject(links)).json()).toEqual([])
  })
})

it('sugere símbolos sem incluir corpos, arquivos ignorados ou atalhos', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'claudinei-context-'))
  try {
    execFileSync('git', ['init', '-q', dir])
    writeFileSync(join(dir, '.gitignore'), 'ignored.ts\n')
    writeFileSync(join(dir, 'src.ts'), 'export function readDraft() { return "privado" }')
    writeFileSync(join(dir, 'ignored.ts'), 'function readDraftIgnored() {}')
    symlinkSync('src.ts', join(dir, 'link.ts'))
    const matches = await contextMap(dir, 'readDraft')
    expect(matches).toMatchObject([{ path: 'src.ts', symbols: ['readDraft'], changed: true }])
    expect(JSON.stringify(matches)).not.toContain('privado')
    expect(matches[0]).toMatchObject({ lines: [1], covered: false })
    const read = await contextMap(dir, 'readDraft', () => ({ start: 1, end: 4 }))
    expect(read[0]).toMatchObject({ lines: [1], covered: true })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('aceita uma escolha de aparência e descarta chaves malformadas', () => {
  expect(sanitizeAppearance({ theme: 'mare', mascot: 'orbit' })).toMatchObject({
    theme: 'mare',
    mascot: 'orbit',
  })
  expect(sanitizeAppearance({ mascot: '<tag>' }).mascot).toBeUndefined()
})
