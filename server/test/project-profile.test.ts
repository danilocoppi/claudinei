import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { buildApp } from '../src/app.js'
import { openDb, type Db } from '../src/db.js'
import { loadConfig } from '../src/config.js'
import { createSessionManager } from '../src/claude/manager.js'
import { createAuthService, type AuthService } from '../src/auth/index.js'
import { COOKIE_NAME } from '../src/auth/plugin.js'
import { createProjectsService } from '../src/projects.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Perfil (Claude) do terminal: modelo e effort padrão das conversas novas e modelo dos subagentes. */

let db: Db
const pasta = () => mkdtempSync(join(tmpdir(), 'perfil-'))

describe('perfil no serviço de projetos', () => {
  beforeEach(() => { db = openDb(':memory:') })

  it('terminal novo nasce sem perfil (tudo herdado)', () => {
    const p = createProjectsService(db).create({ name: 'A', path: pasta() })
    expect(p).toMatchObject({ claudeModel: null, claudeEffort: null, subagentModel: null })
  })

  it('setProfile grava só as chaves presentes; null limpa', () => {
    const svc = createProjectsService(db)
    const p = svc.create({ name: 'A', path: pasta() })
    expect(svc.setProfile(p.id, { claudeModel: 'sonnet', claudeEffort: 'medium', subagentModel: 'haiku' }))
      .toMatchObject({ claudeModel: 'sonnet', claudeEffort: 'medium', subagentModel: 'haiku' })
    expect(svc.setProfile(p.id, { claudeEffort: null })).toMatchObject({ claudeModel: 'sonnet', claudeEffort: null, subagentModel: 'haiku' })
    expect(svc.get(p.id)).toMatchObject({ claudeModel: 'sonnet', claudeEffort: null, subagentModel: 'haiku' })
  })

  it('setProfile em terminal que não existe devolve undefined', () => {
    expect(createProjectsService(db).setProfile(999, { claudeModel: 'opus' })).toBeUndefined()
  })
})

describe('PATCH /api/projects/:id/profile', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  beforeEach(async () => {
    db = openDb(':memory:')
    const manager = createSessionManager({ db, broadcast: () => {} })
    app = await buildApp({ config: loadConfig({}), db, manager })
  })
  afterEach(async () => { await app.close() })

  const patch = (id: number, payload: unknown, cookies?: Record<string, string>) =>
    app.inject({ method: 'PATCH', url: `/api/projects/${id}/profile`, payload: payload as object, ...(cookies ? { cookies } : {}) })

  it('grava modelo, effort e subagentes e devolve o projeto', async () => {
    const p = createProjectsService(db).create({ name: 'A', path: pasta() })
    const res = await patch(p.id, { claudeModel: 'sonnet', claudeEffort: 'low', subagentModel: 'haiku' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ id: p.id, claudeModel: 'sonnet', claudeEffort: 'low', subagentModel: 'haiku' })
    expect(createProjectsService(db).get(p.id)).toMatchObject({ claudeModel: 'sonnet', claudeEffort: 'low', subagentModel: 'haiku' })
  })

  it('"" e null voltam ao padrão; "inherit" nos subagentes também', async () => {
    const svc = createProjectsService(db)
    const p = svc.create({ name: 'A', path: pasta() })
    svc.setProfile(p.id, { claudeModel: 'opus', claudeEffort: 'high', subagentModel: 'sonnet' })
    const res = await patch(p.id, { claudeModel: '', claudeEffort: null, subagentModel: 'inherit' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ claudeModel: null, claudeEffort: null, subagentModel: null })
  })

  it('"auto" no effort é o padrão (limpa)', async () => {
    const svc = createProjectsService(db)
    const p = svc.create({ name: 'A', path: pasta() })
    svc.setProfile(p.id, { claudeEffort: 'high' })
    expect((await patch(p.id, { claudeEffort: 'auto' })).json().claudeEffort).toBeNull()
  })

  it('valor fora das listas dá 400 profile_invalid e nada muda', async () => {
    const p = createProjectsService(db).create({ name: 'A', path: pasta() })
    for (const body of [
      { claudeModel: 'gpt-5' },
      { claudeEffort: 'ultracode' }, // vale só por sessão: a flag do launch não o aceita
      { claudeEffort: 'turbo' },
      { subagentModel: 'fable' }, // fora da lista do design
      { claudeModel: 3 },
    ]) {
      const res = await patch(p.id, body)
      expect(res.statusCode).toBe(400)
      expect(res.json().code).toBe('profile_invalid')
    }
    expect(createProjectsService(db).get(p.id)).toMatchObject({ claudeModel: null, claudeEffort: null, subagentModel: null })
  })

  it('terminal que não existe dá 404', async () => {
    const res = await patch(9999, { claudeModel: 'opus' })
    expect(res.statusCode).toBe(404)
    expect(res.json().code).toBe('project_not_found')
  })

  describe('acesso', () => {
    let auth: AuthService
    const cookieOf = (res: any): Record<string, string> => {
      const c = res.cookies.find((x: any) => x.name === COOKIE_NAME)
      return c ? { [COOKIE_NAME]: c.value } : {}
    }
    beforeEach(async () => {
      await app.close()
      db = openDb(':memory:')
      auth = createAuthService({ db })
      const manager = createSessionManager({ db, broadcast: () => {} })
      app = await buildApp({ config: loadConfig({}), db, manager, auth, usage: { getLimits: async () => [] } })
    })

    it('quem não tem acesso ao terminal recebe 403; quem tem grava', async () => {
      const projects = createProjectsService(db)
      const dela = projects.create({ name: 'Alfa', path: pasta() })
      const alheio = projects.create({ name: 'Beta', path: pasta() })
      auth.users.create({ username: 'ana', password: 'abcd1234', projectIds: [dela.id] })
      const ana = cookieOf(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ana', password: 'abcd1234' } }))
      expect((await patch(alheio.id, { subagentModel: 'haiku' }, ana)).statusCode).toBe(403)
      expect(projects.get(alheio.id)?.subagentModel).toBeNull()
      expect((await patch(dela.id, { subagentModel: 'haiku' }, ana)).statusCode).toBe(200)
      expect(projects.get(dela.id)?.subagentModel).toBe('haiku')
    })
  })
})
