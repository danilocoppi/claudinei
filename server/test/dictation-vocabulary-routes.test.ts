import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { createAuthService, type AuthService } from '../src/auth/index.js'
import { COOKIE_NAME } from '../src/auth/plugin.js'
import { createSessionManager } from '../src/claude/manager.js'
import { loadConfig } from '../src/config.js'
import { openDb, type Db } from '../src/db.js'
import { combineVocabulary, correctDictation, type VocabularyEntry } from '../../shared/dictation-vocabulary.js'

let app: Awaited<ReturnType<typeof buildApp>>
let db: Db, auth: AuthService, dir: string, now: number
let beforeHandler: (() => void) | undefined
const personal = { userId: 2, projectId: null }
const project = { userId: 2, projectId: 1 }
type Scope = { userId: number; projectId: number | null }
const local: VocabularyEntry = { scope: 'project', heard: 'api', preferred: 'API local', enabled: true, mode: 'apply' }
const globalRule: VocabularyEntry = { ...local, scope: 'personal', preferred: 'API' }
const url = ({ projectId }: Scope) => projectId === null
  ? '/api/dictation/vocabulary' : `/api/projects/${projectId}/dictation/vocabulary`
const cookies = (id: number): Record<string, string> => id ? { [COOKIE_NAME]: auth.tokens.signUser(id, 0) } : {}
const get = (scope: Scope) => app.inject({ url: url(scope), cookies: cookies(scope.userId) })
const put = (scope: Scope, revision: unknown, entries: unknown, extra = {}) => app.inject({
  method: 'PUT', url: url(scope), cookies: cookies(scope.userId), payload: { ...scope, revision, entries, ...extra },
})
const state = (scope: Scope, revision = 0, entries: VocabularyEntry[] = []) => ({ ...scope, revision, entries })

async function start() {
  auth = createAuthService({ db, now: () => now })
  const manager = createSessionManager({ db, broadcast: () => {} })
  const config = loadConfig({
    CLAUDINEI_DB: db.name, CLAUDINEI_PORT: '0', CLAUDE_CONFIG_DIR: dir, CLAUDINEI_UPLOADS: dir,
    CLAUDINEI_SPEECH: dir, CLAUDINEI_SCHEDULES: dir, CLAUDINEI_SCRATCH: dir, CLAUDINEI_PROGRESS: dir,
  })
  app = await buildApp({ config, db, manager, auth })
  app.addHook('preHandler', async () => { beforeHandler?.() })
}

beforeEach(async () => {
  beforeHandler = undefined
  now = Date.parse('2026-09-07T09:59:58Z')
  dir = mkdtempSync(join(tmpdir(), 'vocabulary-'))
  db = openDb(join(dir, 'db.sqlite'))
  db.exec(`
    INSERT INTO projects(id, name, path) VALUES (1,'Alfa','/alfa'), (2,'Beta','/beta');
    INSERT INTO users(id, username, password_hash, is_admin)
      VALUES (1,'admin','-',1), (2,'ana','-',0), (3,'bia','-',0);
    INSERT INTO user_projects VALUES (2,1), (2,2), (3,1);
  `)
  await start()
})
afterEach(async () => {
  await app.close()
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('dicionário persistido', () => {
  it('inicializa banco antigo, edita, desliga, reabre, religa e remove sem reciclar revisão', async () => {
    const initial = await get(project)
    expect(initial.statusCode).toBe(200)
    expect(initial.headers['cache-control']).toContain('no-store')
    expect(initial.json()).toEqual(state(project))
    expect((await put(personal, 0, [globalRule])).statusCode).toBe(200)
    expect((await put(project, 0, [local])).json()).toEqual({ status: 'saved', current: state(project, 1, [local]) })
    const edited = { ...local, preferred: 'API Alfa', language: 'pt' as const }
    expect((await put(project, 1, [edited])).statusCode).toBe(200)
    const disabled = { ...edited, enabled: false }
    expect((await put(project, 2, [disabled])).statusCode).toBe(200)
    await app.close()
    db.close()
    db = openDb(join(dir, 'db.sqlite'))
    await start()
    const base = (await get(personal)).json()
    expect(combineVocabulary(base)).toEqual({ entries: [globalRule] })
    const scope = (await get(project)).json()
    expect(scope).toEqual(state(project, 3, [disabled]))
    const combined = combineVocabulary(base, scope)
    expect(combined.entries).toEqual([globalRule, disabled])
    expect(correctDictation('api', combined.entries, 'pt').text).toBe('API')
    await put(project, 3, [edited])
    const rules = combineVocabulary(base, (await get(project)).json()).entries
    expect(correctDictation('api', rules, 'pt').text).toBe('API Alfa')
    expect(correctDictation('api', rules, 'en').text).toBe('API')
    await put(project, 4, [])
    expect((await get(project)).json()).toEqual(state(project, 5))
    expect((await put(project, 0, [local])).statusCode).toBe(409)
    expect((await get(personal)).json()).toEqual(state(personal, 1, [globalRule]))
  })

  it.each(['mesma regra', 'outra regra'])('duas janelas na %s não sobrescrevem a primeira alteração', async kind => {
    const second = { ...local, heard: 'tadarela', preferred: 'Tagarela' }
    await put(project, 0, [local, second])
    const a = (await get(project)).json(), b = (await get(project)).json()
    a.entries[0].enabled = false
    b.entries[kind === 'mesma regra' ? 0 : 1].mode = 'suggest'
    const first = await put(project, a.revision, a.entries)
    const stale = await put(project, b.revision, b.entries)
    expect(first.statusCode).toBe(200)
    expect(stale.statusCode).toBe(409)
    expect(stale.json()).toEqual({ status: 'conflict', current: state(project, 2, a.entries) })
    expect((await get(project)).json()).toEqual(first.json().current)
  })

  it('dois primeiros PUTs concorrentes criam uma só revisão pessoal', async () => {
    const results = await Promise.all([put(personal, 0, [globalRule]), put(personal, 0, [])])
    expect(results.map(r => r.statusCode).sort()).toEqual([200, 409])
    for (const result of results) expect(result.json().current).toEqual((await get(personal)).json())
  })

  it('não cruza contas, nem projetos, nem devolve regra alheia em conflito', async () => {
    await put(personal, 0, [globalRule])
    await put(project, 0, [local])
    for (const other of [{ ...project, projectId: 2 }, { ...project, userId: 3 }, { ...project, userId: 1 }, { ...personal, userId: 3 }]) {
      expect((await get(other)).json()).toEqual(state(other))
      expect((await put(other, 1, [])).json()).toEqual({ status: 'conflict', current: state(other) })
    }
    expect((await put(project, 1, [], { userId: 3 })).statusCode).toBe(403)
    expect((await put(project, 1, [], { projectId: 2 })).statusCode).toBe(403)
    expect((await get(project)).json()).toEqual(state(project, 1, [local]))
    expect(combineVocabulary(state(personal), state({ ...project, userId: 3 }, 1, [local])))
      .toMatchObject({ entries: [], warning: 'unavailable' })
  })

  it('não revela existência, revisão nem regras para quem perdeu o acesso', async () => {
    await put(project, 0, [local])
    auth.users.update(2, { projectIds: [] })
    for (const scope of [project, { ...project, projectId: 2 }, { ...project, projectId: 987 }]) {
      for (const r of [await get(scope), await put(scope, 0, [local])]) {
        expect(r.statusCode).toBe(403)
        expect(r.json()).toEqual({ error: 'forbidden_project' })
      }
    }
    expect((await get(personal)).statusCode).toBe(200)
    expect((await get({ userId: 1, projectId: 987 })).statusCode).toBe(403)
  })

  it.each(['permissão', 'admin', 'horário', 'sessão'])('revê %s entre autenticação e acesso à linha', async kind => {
    const scope = kind === 'admin' ? { userId: 1, projectId: 1 } : project
    const id = scope.userId
    await put(scope, 0, [local])
    if (kind === 'horário') auth.users.update(id, { accessHours: {
      timeZone: 'UTC', windows: [{ days: [1], start: '09:00', end: '10:00' }],
    } })
    for (const request of [() => get(scope), () => put(scope, 1, [])]) {
      beforeHandler = () => {
        if (kind === 'permissão') auth.users.update(id, { projectIds: [] })
        if (kind === 'admin') db.exec('UPDATE users SET is_admin=0 WHERE id=1')
        if (kind === 'horário') now += 3000
        if (kind === 'sessão') auth.users.bumpTokenVersion(id)
      }
      const response = await request()
      expect(response.statusCode).toBe(403)
      expect(response.body).not.toContain(local.preferred)
      beforeHandler = undefined
      now = Date.parse('2026-09-07T09:59:58Z')
      db.exec('UPDATE users SET is_admin=1 WHERE id=1; UPDATE users SET token_version=0')
      auth.users.update(2, { projectIds: [1] })
      expect((await get(scope)).json()).toEqual(state(scope, 1, [local]))
    }
  })

  it('recusa serviço e pedido sem sessão, preserva o pré-setup separado', async () => {
    for (const scope of [personal, project]) {
      expect((await app.inject({ url: url(scope) })).statusCode).toBe(401)
      expect((await app.inject({ url: url(scope), cookies: { [COOKIE_NAME]: auth.tokens.signService() } })).statusCode).toBe(403)
    }
    db.exec('DELETE FROM users')
    const offline = { userId: 0, projectId: null }
    expect((await put(offline, 0, [globalRule])).statusCode).toBe(200)
    expect((await get(offline)).json()).toEqual(state(offline, 1, [globalRule]))
    db.exec("INSERT INTO users(id,username,password_hash) VALUES (2,'outra','-')")
    expect((await get(personal)).json()).toEqual(state(personal))
  })

  it('apaga só as linhas vinculadas ao projeto e ao usuário removidos', async () => {
    await put(personal, 0, [globalRule])
    await put(project, 0, [local])
    await put({ ...project, projectId: 2 }, 0, [local])
    await put({ ...personal, userId: 3 }, 0, [globalRule])
    db.exec('DELETE FROM projects WHERE id=1')
    const count = () => db.prepare('SELECT count(*) FROM dictation_vocabulary').pluck().get()
    expect(count()).toBe(3)
    auth.users.remove(2)
    expect(count()).toBe(1)
    expect((await get({ ...personal, userId: 3 })).json().entries).toEqual([globalRule])
    expect(db.pragma('foreign_key_check')).toEqual([])
  })
})

describe('validação e leitura segura', () => {
  it('só guarda campos conhecidos e preenche modos antigos sem alterar o banco na leitura', async () => {
    const legacy = { ...globalRule, mode: undefined, extra: 'descartar', userId: 7 }
    const filled = { ...globalRule, mode: 'suggest' as const }
    const result = await put(personal, 0, [legacy], { other: 'extra' })
    expect(result.statusCode).toBe(200)
    const raw = () => db.prepare('SELECT entries FROM dictation_vocabulary').pluck().get() as string
    expect(JSON.parse(raw())).toEqual([filled])
    db.prepare('UPDATE dictation_vocabulary SET entries=?').run(JSON.stringify([legacy]))
    expect((await get(personal)).json()).toEqual(state(personal, 1, [filled]))
    expect(raw()).toBe(JSON.stringify([legacy]))
  })

  it('recusa revisões, escopos e entradas inválidas sem alterar a lista', async () => {
    await put(project, 0, [local])
    for (const revision of [undefined, null, -1, 1.2, '1', true, 2 ** 53]) {
      expect((await put(project, revision, [])).statusCode).toBe(400)
    }
    for (const entries of [null, undefined, {}, [null], [globalRule], [local, { ...local, heard: 'Api' }],
      [{ ...local, mode: null }], [{ ...local, enabled: 'true' }], [{ ...local, language: 'auto' }],
      [{ ...local, heard: 'x'.repeat(81) }], [{ ...local, preferred: 'teste\u200b' }],
      Array.from({ length: 101 }, (_, i) => ({ ...local, heard: 'api ' + i }))]) {
      expect((await put(project, 1, entries)).statusCode).toBe(400)
    }
    expect((await get(project)).json()).toEqual(state(project, 1, [local]))
  })

  it('aceita 100 regras com dois campos de 80 caracteres e limita o corpo em bytes', async () => {
    const entries = Array.from({ length: 100 }, (_, i) => ({
      ...local, heard: String(i).padStart(80, '漢'), preferred: '界'.repeat(80), language: 'es',
    }))
    expect((await put(project, 0, entries)).statusCode).toBe(200)
    expect((await put(project, 1, [], { extra: 'x'.repeat(130 * 1024) })).statusCode).toBe(413)
    expect((await get(project)).json().entries).toEqual(entries)
  })

  it.each(['{', 'null', '[{}]', JSON.stringify([globalRule])])('preserva registro ilegível %s mesmo com revisão conhecida', async raw => {
    await put(personal, 0, [globalRule])
    await put(project, 0, [local])
    db.prepare('UPDATE dictation_vocabulary SET entries=? WHERE project_id=1').run(raw)
    const broken = (await get(project)).json()
    expect(broken).toEqual({ ...project, revision: null, entries: [], warning: 'corrupt' })
    const merged = combineVocabulary((await get(personal)).json(), broken)
    expect(merged.warning).toBe('corrupt')
    expect(correctDictation('api', merged.entries, 'pt').text).toBe('api')
    for (const revision of [0, 1]) expect((await put(project, revision, [])).statusCode).toBe(503)
    expect(db.prepare('SELECT entries, revision FROM dictation_vocabulary WHERE project_id=1').get())
      .toEqual({ entries: raw, revision: 1 })
  })

  it('mantém o ditado intacto e recusa gravação se faltar a tabela', async () => {
    db.exec('DROP TABLE dictation_vocabulary')
    const missing = await get(personal)
    expect(missing.statusCode).toBe(200)
    expect(missing.json()).toEqual({ ...personal, revision: null, entries: [], warning: 'unavailable' })
    expect(combineVocabulary(missing.json(), state(project, 1, [local]))).toEqual({ entries: [], warning: 'unavailable' })
    expect((await put(personal, 0, [globalRule])).statusCode).toBe(503)
  })

  it('não cria duas linhas para o mesmo escopo se o índice for perdido', async () => {
    await put(personal, 0, [globalRule])
    db.exec('DROP INDEX dictation_vocabulary_scope')
    expect((await put(personal, 1, [])).statusCode).toBe(503)
    expect(db.prepare('SELECT revision FROM dictation_vocabulary').all()).toEqual([{ revision: 1 }])
  })
})
