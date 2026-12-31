import { codexMetadata } from '../src/engine/codex/codex-metadata.js'
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'
import { buildApp } from '../src/app.js'
import { openDb, type Db } from '../src/db.js'
import { loadConfig } from '../src/config.js'
import { createSessionManager } from '../src/claude/manager.js'
import { ClaudeSession, type SessionOptions } from '../src/claude/session.js'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { __resetModelsCache } from '../src/engine/kimi/kimi-engine.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const FAKE = join(__dirname, 'fake-claude.mjs')
const fakeFactory = (opts: SessionOptions) =>
  new ClaudeSession({ ...opts, claudeBin: process.execPath, extraArgsOverride: [FAKE] })

let app: Awaited<ReturnType<typeof buildApp>>
let db: Db
let projectId: number

const waitUntil = async (cond: () => boolean, ms = 5000) => {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 20))
  }
}

beforeEach(async () => {
  db = openDb(':memory:')
  const manager = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: () => {} })
  app = await buildApp({ config: loadConfig({}), db, manager })
  const post = await app.inject({
    method: 'POST', url: '/api/projects',
    payload: { name: 'P1', path: mkdtempSync(join(tmpdir(), 'tm-')) },
  })
  projectId = post.json().id
})

// Alguns testes de preview setam CLAUDE_CONFIG_DIR (claudeEngine lê direto do
// process.env — self-contained) — não pode vazar para outros arquivos de teste.
const ORIGINAL_CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR
afterEach(() => {
  if (ORIGINAL_CLAUDE_CONFIG_DIR === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = ORIGINAL_CLAUDE_CONFIG_DIR
})

describe('rotas de sessões', () => {
  describe('effort por modelo Codex', () => {
    beforeEach(() => {
      db.prepare(`INSERT INTO sessions (local_id, project_id, engine, status, model, effort)
        VALUES ('codex-options', ?, 'codex', 'stopped', 'gpt-6-astra', 'ultra')`).run(projectId)
    })
    it('persiste max/ultra para Astra', async () => {
      for (const effort of ['max', 'ultra']) {
        const res = await app.inject({ method: 'PATCH', url: '/api/sessions/codex-options/options', payload: { effort } })
        expect(res.statusCode).toBe(200)
        expect(res.json().effort).toBe(effort)
      }
    })
    it('trocar para Luna exige escolha explícita em vez de alterar ultra', async () => {
      const res = await app.inject({ method: 'PATCH', url: '/api/sessions/codex-options/options', payload: { model: 'gpt-5.6-luna' } })
      expect(res.statusCode).toBe(400)
      expect(db.prepare('SELECT model, effort FROM sessions WHERE local_id=?').get('codex-options')).toMatchObject({ model:'gpt-6-astra', effort:'ultra' })
      const chosen = await app.inject({ method: 'PATCH', url: '/api/sessions/codex-options/options', payload: { model: 'gpt-5.6-luna', effort:'medium' } })
      expect(chosen.statusCode).toBe(200)
      const invalid = await app.inject({ method: 'PATCH', url: '/api/sessions/codex-options/options', payload: { effort: 'ultra' } })
      expect(invalid.statusCode).toBe(400)
      expect(invalid.json().error).toContain('não é suportado')
    })
    it('valida modelo + effort juntos antes de mudar o modelo', async () => {
      const res = await app.inject({ method: 'PATCH', url: '/api/sessions/codex-options/options', payload: { model: 'gpt-6.2-sol', effort: 'persistent' } })
      expect(res.statusCode).toBe(400)
      expect(db.prepare('SELECT model FROM sessions WHERE local_id=?').get('codex-options')).toEqual({ model: 'gpt-6-astra' })
    })
    it('rejeita modelo ausente sem criar ou alterar sessão e aceita persistent no Astra 6.3', async () => {
      const url = '/api/sessions/codex-options/options'
      const catalog = codexMetadata.catalog()
      const snapshot = vi.spyOn(codexMetadata,'selection').mockReturnValue({catalog:{...catalog,catalogConfirmed:true},epoch:1,identified:true,rejected:false})
      const payload = { engine: 'codex', model: 'gpt-retired' }
      expect((await app.inject({ method: 'POST', url: `/api/projects/${projectId}/sessions`, payload })).statusCode).toBe(400)
      expect((await app.inject({ method: 'PATCH', url, payload })).statusCode).toBe(400)
      snapshot.mockRestore()
      const response = await app.inject({ method: 'PATCH', url, payload: { model: 'gpt-6.3-astra', effort: 'persistent' } })
      expect(response.json()).toMatchObject({ model: 'gpt-6.3-astra', effort: 'persistent' })
    })
    it('auto remove o override persistido', async () => {
      const res = await app.inject({ method: 'PATCH', url: '/api/sessions/codex-options/options', payload: { effort: 'auto' } })
      expect(res.statusCode).toBe(200)
      expect(res.json().effort).toBeNull()
    })
  })
  it('cria sessão para projeto e lista', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/projects/${projectId}/sessions` })
    expect(res.statusCode).toBe(201)
    const { localId } = res.json()
    await waitUntil(() => {
      const row = db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any
      return row?.status === 'idle'
    })
    const list = await app.inject({ method: 'GET', url: '/api/sessions' })
    expect(list.json().some((s: any) => s.localId === localId)).toBe(true)
    await app.inject({ method: 'POST', url: `/api/sessions/${localId}/stop` })
  })

  it('cria sessão com body { continueConversation:false, permissionMode:"default" }', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/sessions`,
      payload: { continueConversation: false, permissionMode: 'default' },
    })
    expect(res.statusCode).toBe(201)
    const { localId } = res.json()
    expect(res.json().permissionMode).toBe('default')
    const row = db.prepare('SELECT permission_mode FROM sessions WHERE local_id=?').get(localId) as any
    expect(row.permission_mode).toBe('default')
    await app.inject({ method: 'POST', url: `/api/sessions/${localId}/stop` })
  })

  it('cria sessão com model:"haiku" → 201 e persiste model', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/sessions`,
      payload: { model: 'haiku' },
    })
    expect(res.statusCode).toBe(201)
    const { localId } = res.json()
    const row = db.prepare('SELECT model FROM sessions WHERE local_id=?').get(localId) as any
    expect(row.model).toBe('haiku')
    await app.inject({ method: 'POST', url: `/api/sessions/${localId}/stop` })
  })

  it('cria sessão com model:"fable" → 201 e persiste model', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/sessions`,
      payload: { model: 'fable' },
    })
    expect(res.statusCode).toBe(201)
    const { localId } = res.json()
    const row = db.prepare('SELECT model FROM sessions WHERE local_id=?').get(localId) as any
    expect(row.model).toBe('fable')
    await app.inject({ method: 'POST', url: `/api/sessions/${localId}/stop` })
  })

  it('nome completo de modelo ("claude-fable-5") é aceito e persiste', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/sessions`,
      payload: { model: 'claude-fable-5' },
    })
    expect(res.statusCode).toBe(201)
    const { localId } = res.json()
    const row = db.prepare('SELECT model FROM sessions WHERE local_id=?').get(localId) as any
    expect(row.model).toBe('claude-fable-5')
    await app.inject({ method: 'POST', url: `/api/sessions/${localId}/stop` })
  })

  it.each(['claude-opus-5-6[1m]','opus[1m]','mimir-9'])('aceita %s como argumento Claude',async model=>{
    const res=await app.inject({method:'POST',url:'/api/projects/'+projectId+'/sessions',payload:{model}})
    expect(res.statusCode).toBe(201)
    await app.inject({method:'POST',url:'/api/sessions/'+res.json().localId+'/stop'})
  })

  it('nome completo com metachars ("claude-x; rm") é recusado antes da criação', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/sessions`,
      payload: { model: 'claude-x; rm' },
    })
    expect(res.statusCode).toBe(400)
    expect(res.json().code).toBe('model_unavailable')
  })

  it('model fora do allowlist ("evil; rm") é recusado antes da criação', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/sessions`,
      payload: { model: 'evil; rm' },
    })
    expect(res.statusCode).toBe(400)
    expect(res.json().code).toBe('model_unavailable')
  })

  it('segunda sessão do mesmo projeto → 409', async () => {
    const r1 = await app.inject({ method: 'POST', url: `/api/projects/${projectId}/sessions` })
    const res = await app.inject({ method: 'POST', url: `/api/projects/${projectId}/sessions` })
    expect(res.statusCode).toBe(409)
    expect(res.json()).toMatchObject({ code: 'session_already_active', params: { project: 'P1' } })
    await app.inject({ method: 'POST', url: `/api/sessions/${r1.json().localId}/stop` })
  })

  it('projeto inexistente → 404', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/projects/9999/sessions' })
    expect(res.statusCode).toBe(404)
  })

  it('history sem transcript retorna página vazia no começo', async () => {
    const r1 = await app.inject({ method: 'POST', url: `/api/projects/${projectId}/sessions` })
    const { localId } = r1.json()
    const res = await app.inject({ method: 'GET', url: `/api/sessions/${localId}/history` })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ events: [], before: 0, atStart: true })
    await app.inject({ method: 'POST', url: `/api/sessions/${localId}/stop` })
  })

  it('stop retorna 204', async () => {
    const r1 = await app.inject({ method: 'POST', url: `/api/projects/${projectId}/sessions` })
    const { localId } = r1.json()
    await waitUntil(() => {
      const row = db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any
      return row?.status === 'idle'
    })
    const res = await app.inject({ method: 'POST', url: `/api/sessions/${localId}/stop` })
    expect(res.statusCode).toBe(204)
  })

  it('revive de sessão ainda ativa retorna 400', async () => {
    const r1 = await app.inject({ method: 'POST', url: `/api/projects/${projectId}/sessions` })
    const { localId } = r1.json()
    await waitUntil(() => {
      const row = db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any
      return row?.status === 'idle'
    })
    const res = await app.inject({ method: 'POST', url: `/api/sessions/${localId}/revive` })
    expect(res.statusCode).toBe(400)
    await app.inject({ method: 'POST', url: `/api/sessions/${localId}/stop` })
  })

  it('history de sessão inexistente retorna 404', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/sessions/nao-existe/history' })
    expect(res.statusCode).toBe(404)
  })

  it('PATCH /options troca modo e persiste', async () => {
    const r1 = await app.inject({ method: 'POST', url: `/api/projects/${projectId}/sessions` })
    const { localId } = r1.json()
    await waitUntil(() => { const row = db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any; return row?.status === 'idle' })
    const res = await app.inject({ method: 'PATCH', url: `/api/sessions/${localId}/options`, payload: { permissionMode: 'plan' } })
    expect(res.statusCode).toBe(200)
    expect(res.json().permissionMode).toBe('plan')
    await app.inject({ method: 'POST', url: `/api/sessions/${localId}/stop` })
  })

  it('PATCH /options persiste effort e devolve no SessionInfo', async () => {
    const r1 = await app.inject({ method: 'POST', url: `/api/projects/${projectId}/sessions` })
    const { localId } = r1.json()
    const res = await app.inject({ method: 'PATCH', url: `/api/sessions/${localId}/options`, payload: { effort: 'max' } })
    expect(res.statusCode).toBe(200)
    expect(res.json().effort).toBe('max')
    await app.inject({ method: 'POST', url: `/api/sessions/${localId}/stop` })
  })

  it('PATCH /options com effort inválido → 400 (allowlist estrita — vai ao argv)', async () => {
    const r1 = await app.inject({ method: 'POST', url: `/api/projects/${projectId}/sessions` })
    const res = await app.inject({ method: 'PATCH', url: `/api/sessions/${r1.json().localId}/options`, payload: { effort: 'ultracode; rm -rf' } })
    expect(res.statusCode).toBe(400)
    await app.inject({ method: 'POST', url: `/api/sessions/${r1.json().localId}/stop` })
  })

  it('PATCH /options com modo inválido → 400', async () => {
    const r1 = await app.inject({ method: 'POST', url: `/api/projects/${projectId}/sessions` })
    const res = await app.inject({ method: 'PATCH', url: `/api/sessions/${r1.json().localId}/options`, payload: { permissionMode: 'evil' } })
    expect(res.statusCode).toBe(400)
    await app.inject({ method: 'POST', url: `/api/sessions/${r1.json().localId}/stop` })
  })

})

describe('model por engine (a validação é das capabilities da engine, não só do Claude)', () => {
  // Os modelos do Kimi vêm do config.toml do usuário (KIMI_CODE_HOME isolado por
  // teste, como em kimi-engine.test.ts) — ids como "kimi-code/k3" não batem no
  // allowlist do Claude e eram descartados silenciosamente pela rota.
  const envBackup = { KIMI_CODE_HOME: process.env.KIMI_CODE_HOME }
  beforeEach(() => {
    const home = mkdtempSync(join(tmpdir(), 'kimi-user-'))
    writeFileSync(join(home, 'config.toml'),
      'default_model = "kimi-code/k3"\n\n[models."kimi-code/k3"]\nmodel = "k3"\n\n[models."kimi-code/kimi-for-coding"]\nmodel = "kimi-for-coding"\n')
    process.env.KIMI_CODE_HOME = home
    __resetModelsCache()
  })
  afterEach(() => {
    if (envBackup.KIMI_CODE_HOME === undefined) delete process.env.KIMI_CODE_HOME
    else process.env.KIMI_CODE_HOME = envBackup.KIMI_CODE_HOME
    __resetModelsCache()
  })

  it('cria sessão kimi com model declarado no config → 201 e persiste', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/sessions`,
      payload: { engine: 'kimi', model: 'kimi-code/k3' },
    })
    expect(res.statusCode).toBe(201)
    const { localId } = res.json()
    const row = db.prepare('SELECT model FROM sessions WHERE local_id=?').get(localId) as any
    expect(row.model).toBe('kimi-code/k3')
    await app.inject({ method: 'POST', url: `/api/sessions/${localId}/stop` })
  })

  it('PATCH /options em sessão kimi aplica o model e devolve no SessionInfo', async () => {
    const r1 = await app.inject({ method: 'POST', url: `/api/projects/${projectId}/sessions`, payload: { engine: 'kimi' } })
    const { localId } = r1.json()
    await waitUntil(() => { const row = db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any; return row?.status === 'idle' })
    const res = await app.inject({ method: 'PATCH', url: `/api/sessions/${localId}/options`, payload: { model: 'kimi-code/kimi-for-coding' } })
    expect(res.statusCode).toBe(200)
    expect(res.json().model).toBe('kimi-code/kimi-for-coding')
    const row = db.prepare('SELECT model FROM sessions WHERE local_id=?').get(localId) as any
    expect(row.model).toBe('kimi-code/kimi-for-coding')
    await app.inject({ method: 'POST', url: `/api/sessions/${localId}/stop` })
  })

  it('PATCH /options com model de outra engine ("opus" em sessão kimi) é recusado', async () => {
    const r1 = await app.inject({ method: 'POST', url: `/api/projects/${projectId}/sessions`, payload: { engine: 'kimi' } })
    const { localId } = r1.json()
    const res = await app.inject({ method: 'PATCH', url: `/api/sessions/${localId}/options`, payload: { model: 'opus' } })
    expect(res.statusCode).toBe(400)
    expect(res.json().code).toBe('model_unavailable')
    await app.inject({ method: 'POST', url: `/api/sessions/${localId}/stop` })
  })

  it('PATCH /options com model:"" limpa (volta ao Padrão)', async () => {
    const r1 = await app.inject({ method: 'POST', url: `/api/projects/${projectId}/sessions`, payload: { engine: 'kimi', model: 'kimi-code/k3' } })
    const { localId } = r1.json()
    await waitUntil(() => { const row = db.prepare('SELECT status FROM sessions WHERE local_id=?').get(localId) as any; return row?.status === 'idle' })
    const res = await app.inject({ method: 'PATCH', url: `/api/sessions/${localId}/options`, payload: { model: '' } })
    expect(res.statusCode).toBe(200)
    expect(res.json().model == null).toBe(true)
    const row = db.prepare('SELECT model FROM sessions WHERE local_id=?').get(localId) as any
    expect(row.model == null).toBe(true)
    await app.inject({ method: 'POST', url: `/api/sessions/${localId}/stop` })
  })
})

describe('preview de conversa anterior (sessão nova com --continue, antes do init)', () => {
  it('continue_latest=1 → devolve o transcript mais recente da pasta; =0 → página vazia', async () => {
    const { mkdirSync, writeFileSync } = await import('node:fs')
    const cfgDir = mkdtempSync(join(tmpdir(), 'cfg-'))
    const projPath = mkdtempSync(join(tmpdir(), 'tm-'))
    const dir = join(cfgDir, 'projects', projPath.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'sid-antiga.jsonl'),
      '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"conversa anterior da pasta"}]}}\n')

    // claudeEngine resolve o config dir do próprio process.env (self-contained,
    // não depende do objeto config injetado) — ver server/src/engine/claude-engine.ts.
    process.env.CLAUDE_CONFIG_DIR = cfgDir
    // manager construído ANTES das rows (a varredura de órfãs do boot não pode vê-las)
    const mgr = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: () => {} })
    const app2 = await buildApp({ config: loadConfig({ CLAUDE_CONFIG_DIR: cfgDir }), db, manager: mgr })
    const proj = await app2.inject({ method: 'POST', url: '/api/projects', payload: { name: 'P-preview', path: projPath } })
    const pid = proj.json().id

    // sessão nova em starting, sem claude_session_id (o init real só chega com a 1ª mensagem)
    db.prepare(
      `INSERT INTO sessions (local_id, project_id, status, continue_latest) VALUES ('prev-1', ?, 'starting', 1)`,
    ).run(pid)
    const h1 = await app2.inject({ method: 'GET', url: '/api/sessions/prev-1/history' })
    expect(h1.statusCode).toBe(200)
    expect(JSON.stringify(h1.json())).toContain('conversa anterior da pasta')

    // sem continue: nada de preview (a conversa antiga NÃO será retomada)
    db.prepare(
      `INSERT INTO sessions (local_id, project_id, status, continue_latest) VALUES ('prev-0', ?, 'starting', 0)`,
    ).run(pid)
    const h0 = await app2.inject({ method: 'GET', url: '/api/sessions/prev-0/history' })
    expect(h0.json()).toEqual({ events: [], before: 0, atStart: true })

    await app2.close()
  })
})

describe('preview em pasta compartilhada (dois terminais, uma pasta)', () => {
  it('mostra o thread PRÓPRIO, e vazio para quem ainda não tem', async () => {
    const { mkdirSync, writeFileSync, utimesSync } = await import('node:fs')
    const cfgDir = mkdtempSync(join(tmpdir(), 'cfg-'))
    const projPath = mkdtempSync(join(tmpdir(), 'tm-juntos-'))
    const dir = join(cfgDir, 'projects', projPath.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'sid-minha.jsonl'),
      '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"a minha conversa"}]}}\n')
    writeFileSync(join(dir, 'sid-alheia.jsonl'),
      '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"a conversa do vizinho"}]}}\n')
    // A do vizinho é a MAIS RECENTE da pasta — exatamente o que o --continue
    // traria, e o que esta rota não pode mais mostrar.
    utimesSync(join(dir, 'sid-minha.jsonl'), new Date(1000000), new Date(1000000))
    utimesSync(join(dir, 'sid-alheia.jsonl'), new Date(2000000), new Date(2000000))

    process.env.CLAUDE_CONFIG_DIR = cfgDir
    const mgr = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: () => {} })
    const app2 = await buildApp({ config: loadConfig({ CLAUDE_CONFIG_DIR: cfgDir }), db, manager: mgr })
    const criar = async (name: string) =>
      (await app2.inject({ method: 'POST', url: '/api/projects', payload: { name, path: projPath } })).json().id
    const meu = await criar('Meu')
    const vizinho = await criar('Vizinho')

    const posse = db.prepare(`INSERT INTO project_threads (project_id, engine, thread_id, seq) VALUES (?, 'claude', ?, ?)`)
    posse.run(meu, 'sid-minha', 1)
    posse.run(vizinho, 'sid-alheia', 2)

    db.prepare(
      `INSERT INTO sessions (local_id, project_id, engine, status, continue_latest) VALUES ('compart-1', ?, 'claude', 'starting', 1)`,
    ).run(meu)
    const h = await app2.inject({ method: 'GET', url: '/api/sessions/compart-1/history' })
    expect(h.statusCode).toBe(200)
    expect(JSON.stringify(h.json())).toContain('a minha conversa')
    expect(JSON.stringify(h.json())).not.toContain('do vizinho')

    // Card sem thread próprio não herda a conversa alheia: vazio é a resposta honesta.
    const terceiro = await criar('Terceiro')
    db.prepare(
      `INSERT INTO sessions (local_id, project_id, engine, status, continue_latest) VALUES ('compart-2', ?, 'claude', 'starting', 1)`,
    ).run(terceiro)
    const h2 = await app2.inject({ method: 'GET', url: '/api/sessions/compart-2/history' })
    expect(h2.json()).toEqual({ events: [], before: 0, atStart: true })

    await app2.close()
  })
})

describe('limite de eventos do histórico (transcripts gigantes não travam o navegador)', () => {
  it('preview devolve no máximo HISTORY_EVENT_LIMIT eventos, os mais recentes', async () => {
    const { mkdirSync, writeFileSync } = await import('node:fs')
    const { HISTORY_EVENT_LIMIT } = await import('../src/routes/sessions.js')
    const cfgDir = mkdtempSync(join(tmpdir(), 'cfg-'))
    const projPath = mkdtempSync(join(tmpdir(), 'tm-'))
    const dir = join(cfgDir, 'projects', projPath.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(dir, { recursive: true })
    const lines = Array.from({ length: HISTORY_EVENT_LIMIT + 50 }, (_, i) =>
      `{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"msg-${i}"}]}}`)
    writeFileSync(join(dir, 'sid-grande.jsonl'), lines.join('\n') + '\n')

    // claudeEngine resolve o config dir do próprio process.env (self-contained).
    process.env.CLAUDE_CONFIG_DIR = cfgDir
    const mgr = createSessionManager({ db, sessionFactory: fakeFactory, broadcast: () => {} })
    const app2 = await buildApp({ config: loadConfig({ CLAUDE_CONFIG_DIR: cfgDir }), db, manager: mgr })
    const proj = await app2.inject({ method: 'POST', url: '/api/projects', payload: { name: 'P-cap', path: projPath } })
    db.prepare(
      `INSERT INTO sessions (local_id, project_id, status, continue_latest) VALUES ('cap-1', ?, 'starting', 1)`,
    ).run(proj.json().id)

    const res = await app2.inject({ method: 'GET', url: '/api/sessions/cap-1/history' })
    const { events, before, atStart } = res.json()
    expect(events).toHaveLength(HISTORY_EVENT_LIMIT)
    // Há mais antes: a página anterior começa no byte do primeiro devolvido.
    expect(atStart).toBe(false)
    expect(before).toBe(events[0].pos)
    // são os MAIS RECENTES: o primeiro devolvido é o 50º do arquivo
    expect(JSON.stringify(events[0])).toContain('msg-50')
    expect(JSON.stringify(events[events.length - 1])).toContain(`msg-${HISTORY_EVENT_LIMIT + 49}`)
    await app2.close()
  })
})

describe('context-alert (faixas globais)', () => {
  const put = (payload: unknown) => app.inject({ method: 'PUT', url: '/api/context-alert', payload: payload as object })
  const get = async () => (await app.inject({ method: 'GET', url: '/api/context-alert' })).json()
  const setKv = (key: string, value: string) =>
    db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value)
  it('GET devolve o padrão 200k/400k/600k sem nada salvo', async () => {
    expect(await get()).toEqual({ steps: [200000, 400000, 600000] })
  })
  it('PUT persiste, ordena e devolve; lista vazia desliga e persiste', async () => {
    expect((await put({ steps: [300000, 150000] })).json()).toEqual({ steps: [150000, 300000] })
    expect(await get()).toEqual({ steps: [150000, 300000] })
    expect((await put({ steps: [] })).json()).toEqual({ steps: [] })
    expect(await get()).toEqual({ steps: [] })
    const seis = [100000, 200000, 300000, 400000, 500000, 1000000]
    expect((await put({ steps: seis })).json()).toEqual({ steps: seis })
  })
  it('valores inválidos → 400 com context_alert_invalid', async () => {
    for (const p of [
      { steps: [0] }, { steps: [-1] }, { steps: [1.5] }, { steps: ['alto'] }, { steps: [200000, 200000] },
      { steps: [1, 2, 3, 4, 5, 6, 7] }, { steps: 200000 }, {}, { warn: 200000, danger: 400000 },
    ]) {
      const res = await put(p)
      expect(res.statusCode).toBe(400)
      expect(res.json().code).toBe('context_alert_invalid')
    }
    expect(await get()).toEqual({ steps: [200000, 400000, 600000] })
  })
  it('migra os limites antigos quando não há faixas salvas', async () => {
    setKv('ctxWarnTokens', '150000'); setKv('ctxDangerTokens', '300000')
    expect(await get()).toEqual({ steps: [150000, 300000] })
    setKv('ctxWarnTokens', '0')
    expect(await get()).toEqual({ steps: [300000] })
    setKv('ctxDangerTokens', '0')
    expect(await get()).toEqual({ steps: [] })
  })
  it('faixas salvas prevalecem sobre os limites antigos', async () => {
    setKv('ctxWarnTokens', '150000'); setKv('ctxDangerTokens', '300000')
    await put({ steps: [500000] })
    expect(await get()).toEqual({ steps: [500000] })
  })
})

describe('auto-compact (limiar global)', () => {
  it('distingue o padrão nativo de Off, inclusive em instalações antigas', async () => {
    const get = async () => (await app.inject({ method: 'GET', url: '/api/auto-compact' })).json()
    expect(await get()).toEqual({ pct: 0, native: true })
    db.prepare("INSERT INTO settings(key,value) VALUES ('autoCompactPct','')").run()
    expect(await get()).toEqual({ pct: 0 })
    expect((await app.inject({ method: 'PUT', url: '/api/auto-compact', payload: { pct: 70 } })).json()).toEqual({ pct: 70 })
    expect((await app.inject({ method: 'GET', url: '/api/auto-compact' })).json()).toEqual({ pct: 70 })
    // 0 desliga
    expect((await app.inject({ method: 'PUT', url: '/api/auto-compact', payload: { pct: 0 } })).json()).toEqual({ pct: 0 })
    expect(await get()).toEqual({ pct: 0 })
    const native = { pct: 0, native: true }
    expect((await app.inject({ method: 'PUT', url: '/api/auto-compact', payload: native })).json()).toEqual(native)
    expect(await get()).toEqual(native)
    for (const pct of [96, -1, 3.5, 'alto', false, null]) {
      expect((await app.inject({ method: 'PUT', url: '/api/auto-compact', payload: { pct } })).statusCode).toBe(400)
    }
  })
})

it('recusa versão antiga até para modelo presente nas duas contas e admite lista sem identidade', async () => {
  const url = '/api/projects/'+projectId+'/sessions'
  const engine = 'codex'
  const catalogRevision = codexMetadata.revision()
  const snapshot = vi.spyOn(codexMetadata,'selection').mockReturnValue({
    catalog:{models:['comum'],efforts:['medium'],catalogConfirmed:true},epoch:1,identified:false,rejected:false,
  })
  try {
    const stale = await app.inject({method:'POST',url,payload:{engine,model:'comum',catalogRevision:'antiga'}})
    expect(stale.json().code).toBe('engine_account_changed')
    expect(db.prepare('SELECT 1 FROM sessions').get()).toBeUndefined()
    const ok = await app.inject({method:'POST',url,payload:{engine,model:'fora-da-lista',catalogRevision,effort:'medium'}})
    expect(ok.statusCode).toBe(201)
    expect(ok.json()).toMatchObject({model:'fora-da-lista',effort:'medium'})
    await app.inject({method:'POST',url:'/api/sessions/'+ok.json().localId+'/stop'})
  } finally { snapshot.mockRestore() }
})

it('celular exige confirmação do esforço oferecido pelo modelo',async()=>{
  const {phoneControls,runPhoneControl}=await import('../src/remote-controls.js')
  const setSessionOptions=vi.fn()
  const mgr={get:()=>({engine:'codex',model:'gpt-6-astra',effort:'ultra'}),setSessionOptions} as any
  const controls=phoneControls(mgr,'a',{status:'idle'} as any,false)!
  const req={id:'a',action:'model' as const,model:'gpt-6-luna'}
  expect(await runPhoneControl(mgr,req,controls,'codex')).toBe(false)
  expect(setSessionOptions).not.toHaveBeenCalled()
  expect(await runPhoneControl(mgr,{...req,effort:'medium'},controls,'codex')).toBe(true)
  expect(setSessionOptions).toHaveBeenCalledWith('a',{model:req.model,effort:'medium'})
})
