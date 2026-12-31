import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest'
import Fastify from 'fastify'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { openDb, type Db } from '../src/db.js'
import { createSessionManager } from '../src/claude/manager.js'
import { ClaudeSession, type SessionOptions } from '../src/claude/session.js'
import { createAuthService, type AuthService } from '../src/auth/index.js'
import { COOKIE_NAME } from '../src/auth/plugin.js'
import { createProjectsService, type Project } from '../src/projects.js'
import { createTerminalStateStore, type TerminalStateDto } from '../src/restart/terminal-state.js'
import { createTasksService } from '../src/tasks.js'
import { createTriageStore } from '../src/triage/store.js'
import type { NextSend } from '../src/queue/next-send.js'
import { registerTerminalStateRoutes } from '../src/routes/terminals.js'
import type { WakeOffline } from '../src/delegate/wake-offline.js'
import { CANCELLED_TEXT } from '../src/delegate/chain.js'

/**
 * A rota do cartão, no app inteiro com autenticação: quem pode acordar, os
 * códigos de erro e a montagem (o estado de A publicado e na lista).
 */

const FAKE = join(fileURLToPath(new URL('.', import.meta.url)), 'fake-claude.mjs')

let app: Awaited<ReturnType<typeof buildApp>>
let db: Db
let auth: AuthService
let manager: ReturnType<typeof createSessionManager>
let wake: WakeOffline | undefined
let nextSend: NextSend | undefined
let broadcasts: any[]
let started: number
let broken: boolean
let a: Project, b: Project
let admin: Record<string, string>, ana: Record<string, string>, bia: Record<string, string>

const tasks = () => createTasksService(db)
const flushed = () => new Promise((r) => setTimeout(r, 5))
const shown = (projectId: number): TerminalStateDto | undefined =>
  broadcasts.filter((m) => m.type === 'terminal_state' && m.state.projectId === projectId).at(-1)?.state

const login = async (username: string): Promise<Record<string, string>> => {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'abcd1234' } })
  return { [COOKIE_NAME]: res.cookies.find((c) => c.name === COOKIE_NAME)!.value }
}

beforeAll(() => {
  const home = mkdtempSync(join(tmpdir(), 'wor-home-'))
  process.env.CLAUDE_CONFIG_DIR = join(home, 'claude')
  process.env.CODEX_HOME = join(home, 'codex')
  // "Instalado" é o binário existir: o do Claude aponta para o Node; o do Codex, para nada.
  process.env.CLAUDINEI_CLAUDE_BIN = process.execPath
  process.env.CLAUDINEI_CODEX_BIN = '/nao/existe/codex'
})

beforeEach(async () => {
  db = openDb(':memory:')
  auth = createAuthService({ db })
  broadcasts = []; started = 0; broken = false; wake = undefined; nextSend = undefined
  manager = createSessionManager({
    db, broadcast: () => {},
    sessionFactory: (opts: SessionOptions) => {
      if (broken) throw new Error('motor recusou')
      started += 1
      return new ClaudeSession({ ...opts, claudeBin: process.execPath, extraArgsOverride: [FAKE] })
    },
    onPresenceChanged: (projectId) => wake?.refresh(projectId),
    onSessionAvailable: (projectId, ctx) => { if (ctx) nextSend?.onSessionAvailable({ projectId, ...ctx }) },
  })
  const dir = mkdtempSync(join(tmpdir(), 'wor-data-'))
  app = await buildApp({
    config: loadConfig({
      CLAUDINEI_DB: join(dir, 'x.db'), CLAUDINEI_UPLOADS: join(dir, 'up'), CLAUDINEI_SCHEDULES: join(dir, 'sch'),
      CLAUDINEI_SCRATCH: join(dir, 'scr'), CLAUDINEI_PROGRESS: join(dir, 'pro'), CLAUDINEI_PAGES: join(dir, 'pag'),
    }),
    db, manager, auth,
    wsHub: { broadcast: (m: object) => broadcasts.push(m), register: () => {} } as never,
    onWakeOfflineReady: (w) => { wake = w },
    onNextSendReady: (n) => { nextSend = n },
  })
  const projects = createProjectsService(db)
  a = projects.create({ name: 'A', path: mkdtempSync(join(tmpdir(), 'wor-a-')) })
  b = projects.create({ name: 'B', path: mkdtempSync(join(tmpdir(), 'wor-b-')), engines: ['claude', 'codex'] })
  auth.users.create({ username: 'root', password: 'abcd1234', isAdmin: true })
  auth.users.create({ username: 'ana', password: 'abcd1234', projectIds: [a.id] })
  auth.users.create({ username: 'bia', password: 'abcd1234', projectIds: [a.id, b.id] })
  ;[admin, ana, bia] = [await login('root'), await login('ana'), await login('bia')]
})

afterEach(async () => {
  await manager.stopAll()
  await app.close()
})

/** O pedido de A a B pela rota do Hermes, com o token de serviço, como o agente faz. */
async function dispatch(description = 'trabalho'): Promise<number> {
  const res = await app.inject({
    method: 'POST', url: '/api/orchestrator/dispatch', headers: bearer(),
    payload: { fromProjectId: a.id, fromEngine: 'claude', toProjectName: 'B', description },
  })
  expect(res.statusCode).toBe(200)
  await flushed()
  return res.json().id
}
const bearer = () => ({ authorization: `Bearer ${auth.tokens.signService(auth.users.serviceTokenVersion())}` })
const post = (payload: object, cookies = admin, engine = 'claude') =>
  app.inject({ method: 'POST', url: `/api/projects/${a.id}/terminals/${engine}/wake-request`, cookies, payload })

describe('delegação pelo cartão de pendências', () => {
  const quote = 'Verificar a entrega'
  const publish = (engine = 'claude', projectId = a.id, tabId?: string) => app.inject({
    method: 'POST', url: '/api/hermes/progress', headers: bearer(),
    payload: { projectId, engine, tabId, state: { title: 'Entrega', now: { title: 'Esperando' }, tasks: [], waiting: [quote] } },
  })
  const delegate = (over: object = {}, cookies = bia) => app.inject({
    method: 'POST', url: '/api/orchestrator/dispatch', cookies,
    payload: { fromProjectId: a.id, fromEngine: 'claude', toProjectName: `@[B]:${b.id}#claude`, toEngine: 'claude',
      description: 'Verifique a entrega sem publicar', waitingItem: quote, ...over },
  })
  const marks = async () => (await app.inject({ method: 'GET', url: `/api/projects/${a.id}/marks?engine=claude`, cookies: bia })).json().marks

  it.each(['marca','delegação'])('republicar mantém o item, retirar e recolocar invalida a %s',async kind=>{
    const post=(waiting:string[])=>app.inject({method:'POST',url:'/api/hermes/progress',headers:bearer(),
      payload:{projectId:a.id,engine:'claude',state:{title:'Etapa '+waiting.length,now:{title:'Fazendo'},tasks:[],waiting}}})
    const submit=(waitingRevision:string)=>kind==='delegação'?delegate({waitingRevision}):app.inject({
      method:'POST',url:'/api/projects/'+a.id+'/marks',cookies:bia,payload:{engine:'claude',quote,waitingRevision,origin:'agent_waiting',state:'done'}})
    const first=(await publish()).json()
    const again=(await post(['outra',quote])).json()
    expect(first.waitingIds?.[0]).toBeTruthy()
    expect(again.waitingIds[1]).toBe(first.waitingIds[0])
    expect((await submit(first.waitingIds[0])).statusCode).toBe(200)
    await post([])
    const back=(await publish()).json()
    expect(back.waitingIds[0]).not.toBe(first.waitingIds[0])
    expect((await submit(first.waitingIds[0])).statusCode).toBe(409)
  })

  it('dispensar resultados da extra mantém o aviso da padrão',async()=>{
    const {createExtraTab,resolveDefault}=await import('../src/tabs/store.js')
    const extra=createExtraTab(db,a.id,'claude','Executor',true).tabId
    const ids=[resolveDefault(db,a.id,'claude')!,extra].map(fromTabId=>{
      const {id}=tasks().create(a.id,b.id,'pedido','in_progress','claude',undefined,{fromTabId})
      tasks().setResult(id,'completed','ok')
      return id
    })
    const res=await app.inject({method:'DELETE',cookies:bia,url:`/api/projects/${a.id}/terminals/claude/task-results?tabId=${extra}`})
    expect(res.statusCode).toBe(200)
    expect(ids.map(id=>tasks().get(id)?.notify)).toEqual(['pending','dismissed'])
  })

  it('a pendência da extra acorda só a extra de destino e reabre na origem certa', async () => {
    const {createExtraTab, resolveDefault} = await import('../src/tabs/store.js')
    const fromTabId = createExtraTab(db,a.id,'claude','Gestor',true).tabId
    const toTabId = createExtraTab(db,b.id,'claude','Executor',true).tabId
    const url = `/api/projects/${a.id}/terminals/claude/wake-request?tabId=${fromTabId}`
    expect((await publish('claude',a.id,fromTabId)).statusCode).toBe(200)
    const send = () => delegate({fromTabId,toTabId})
    const click = (id:number,action:string) => app.inject({method:'POST',url,cookies:bia,
      payload:{projectId:b.id,ids:[id],action}})
    const id = (await send()).json().id
    expect(tasks().get(id)).toMatchObject({fromTabId,requestedTabId:toTabId})
    const last = () => broadcasts.filter(m=>m.type==='operator_marks').at(-1)
    expect(last()).toMatchObject({tabId:fromTabId,marks:[{delegatedTabId:toTabId}]})
    const limited = await app.inject({ method:'GET',url:`/api/projects/${a.id}/marks?engine=claude&tabId=${fromTabId}`,cookies:ana })
    expect(limited.json().marks[0]).toMatchObject({delegatedTaskId:id})
    expect(limited.body).not.toMatch(/delegated(ProjectId|Engine|TabId)/)
    expect((await click(id,'cancel')).statusCode).toBe(200)
    expect(last()).toMatchObject({tabId:fromTabId,marks:[]})
    const next = (await send()).json().id
    const foreign = await app.inject({method:'POST',url:url.replace(fromTabId,resolveDefault(db,a.id,'claude')!),cookies:bia,
      payload:{projectId:b.id,ids:[next],action:'wake'}})
    expect(foreign.statusCode).toBe(409)
    expect((await click(next,'wake')).statusCode).toBe(200)
    expect(manager.list().filter(s=>s.projectId===b.id).map(s=>s.tabId)).toEqual([toTabId])
    expect(tasks().get(next)?.toTabId).toBe(toTabId)
  })

  it('fixa o destino, não acorda sozinho, bloqueia decisões concorrentes e reabre se cancelar', async () => {
    expect((await publish()).statusCode).toBe(200)
    const res = await delegate()
    expect(res.statusCode).toBe(200)
    const { id } = res.json()
    expect(started).toBe(0)
    expect(tasks().get(id)).toMatchObject({ fromProjectId: a.id, fromEngine: 'claude', toProjectId: b.id, requestedEngine: 'claude', status: 'queued' })
    expect(await marks()).toMatchObject([{ quote, delegatedTaskId: id, delegatedProjectId: b.id, delegatedEngine: 'claude' }])
    expect((await delegate({ description: 'outro texto' })).statusCode).toBe(409)
    expect(tasks().list()).toHaveLength(1)
    expect((await post({ projectId: b.id, action: 'cancel', ids: [id] })).statusCode).toBe(200)
    expect(await marks()).toEqual([])
    expect(broadcasts.filter(m => m.type === 'operator_marks').at(-1).marks).toEqual([])
  })

  it('rejeita item ausente, outra permissão, motor de origem e motor indisponível', async () => {
    expect((await delegate()).statusCode).toBe(409)
    await publish()
    const hidden = await delegate({}, ana)
    expect(hidden.statusCode).toBe(403)
    const absent = await delegate({ toProjectName: '@[Inexistente]#codex[Extra]' }, ana)
    expect([absent.statusCode,absent.body]).toEqual([hidden.statusCode,hidden.body])
    expect((await delegate({ toProjectName: 'A' })).statusCode).toBe(400)
    expect((await delegate({ toProjectName: 'B', toEngine: 'codex' })).statusCode).toBe(409)
    expect(tasks().list()).toEqual([])
    expect(await marks()).toEqual([])
  })

  it('a outra engine do próprio terminal é um destino válido', async () => {
    await publish('codex', b.id)
    const res = await delegate({ fromProjectId: b.id, fromEngine: 'codex' })
    expect(res.statusCode).toBe(200)
    expect(tasks().get(res.json().id)).toMatchObject({ fromProjectId: b.id, fromEngine: 'codex', toProjectId: b.id, requestedEngine: 'claude' })
  })

  it('se gravar a marca falhar, não enfileira nem divulga a tarefa', async () => {
    await publish()
    db.exec("CREATE TRIGGER fail_mark BEFORE INSERT ON operator_marks BEGIN SELECT RAISE(ABORT, 'falhou'); END")
    expect((await delegate()).statusCode).toBe(500)
    expect(tasks().list()).toEqual([])
    expect(broadcasts.some(m => m.type === 'task_update')).toBe(false)
  })
})

describe('rota de acordar o terminal offline', () => {
  it('o cartão chega à tela pelo estado de A e pela lista; o clique sobe o B', async () => {
    const id = await dispatch()
    expect(shown(a.id)).toMatchObject({ engine: 'claude', wakeRequests: [{ projectId: b.id, suggested: 'claude', engines: [{ id: 'claude' }], requests: [{ id }] }] })
    const list = await app.inject({ method: 'GET', url: '/api/terminals/state', cookies: ana })
    expect(list.json()).toMatchObject([{ projectId: a.id, wakeRequests: [{ restricted: true, requests: [{ id }] }] }])
    const res = await post({ projectId: b.id, action: 'wake', ids: [id] })
    expect([res.statusCode, res.json()]).toEqual([200, { ok: true }])
    expect(tasks().get(id)).toMatchObject({ status: 'in_progress', toEngine: 'claude' })
    await flushed()
    expect(shown(a.id)?.wakeRequests).toEqual([])
  })

  it('uma aba não reverte o deixar na fila da outra, mesmo com cliente antigo', async () => {
    const id = await dispatch()
    const revision = shown(a.id)!.wakeRequests[0].revision
    expect(revision).toBeTruthy()
    const body = { projectId: b.id, ids: [id], revision }
    expect((await post({ ...body, action: 'leave' })).statusCode).toBe(200)
    for (const action of ['wake', 'cancel', 'leave']) {
      for (const rev of [revision, undefined]) {
        const res = await post({ ...body, action, revision: rev })
        expect([res.statusCode, res.json().code]).toEqual([409, 'wake_gone'])
      }
    }
    expect(started).toBe(0)
    expect(tasks().get(id)).toMatchObject({ status: 'queued', parked: 1 })
  })

  it('pedidos novos invalidam o cartão e a decisão de acordar invalida os demais cliques', async () => {
    const id = await dispatch()
    const old = shown(a.id)!.wakeRequests[0].revision
    const next = await dispatch('segunda')
    const body = { projectId: b.id, ids: [id, next], revision: shown(a.id)!.wakeRequests[0].revision }
    expect((await post({ ...body, action: 'wake', ids: [id], revision: old })).statusCode).toBe(409)
    expect((await post({ ...body, action: 'cancel', revision: old })).statusCode).toBe(409)
    expect(started).toBe(0)
    expect((await post({ ...body, action: 'wake' })).statusCode).toBe(200)
    for (const action of ['leave', 'cancel', 'wake']) expect((await post({ ...body, action })).statusCode).toBe(409)
    expect(started).toBe(1)
    expect(tasks().get(next)).toMatchObject({ parked: 0 })
  })

  it('lista e alteração de preferências filtram os detalhes do destino por usuário', async () => {
    const id = await dispatch()
    tasks().setWakeError([id], 'diagnóstico privado')
    const pending = tasks().create(a.id,b.id,'tarefa','in_progress','claude')
    tasks().setResult(pending.id,'completed','pronto')
    tasks().setNotify([pending.id],'pending')
    createTerminalStateStore(db).startGoal(b.id, 'claude', 'teste')
    for (const cookies of [ana, bia, admin, ana]) {
      const list = await app.inject({ method: 'GET', url: '/api/terminals/state', cookies })
      const prefs = await app.inject({ method: 'PATCH', url: `/api/projects/${a.id}/terminals/claude/restart`, cookies, payload: { autostart: false } })
      createTerminalStateStore(db).recordUsageLimit(a.id, 'claude', { resetsAt:null, origin:'operator' })
      const limit = await app.inject({method:'POST', url:`/api/projects/${a.id}/terminals/claude/limit`,cookies,payload:{action:'cancel'}})
      expect(limit.statusCode).toBe(200)
      for (const state of [list.json().find((s: TerminalStateDto) => s.projectId === a.id), prefs.json(), limit.json()]) {
        expect(state.taskResults.map((t:{id:number})=>t.id)).toEqual([pending.id])
        if (cookies===ana) expect(state.taskResults).toEqual([{id:pending.id,restricted:true}])
        const card = state.wakeRequests[0]
        expect(card.requests[0].id).toBe(id)
        if (cookies === ana) {
          expect(card).toMatchObject({ restricted: true, engines: [], error: null, suggested: null, otherRequests: 0 })
          expect(card.revision).toBeUndefined()
          expect(card.projectId).toBeUndefined()
          expect(card.projectName).toBeUndefined()
        } else expect(card).toMatchObject({ error: 'diagnóstico privado', engines: [{ goal: true }] })
      }
    }
  })

  it('token de serviço: 403 e nada sobe', async () => {
    const id = await dispatch()
    for (const action of ['wake', 'leave', 'cancel']) {
      const res = await app.inject({
        method: 'POST', url: `/api/projects/${a.id}/terminals/claude/wake-request`, headers: bearer(),
        payload: { projectId: b.id, action, ids: [id] },
      })
      expect(res.statusCode).toBe(403)
    }
    expect(started).toBe(0)
    expect(tasks().get(id)).toMatchObject({ status: 'queued', parked: 0 })
  })

  it('a pergunta guardada exige acesso ao projeto de origem, como a tarefa: 403 e nenhuma linha', async () => {
    auth.users.create({ username: 'caio', password: 'abcd1234', projectIds: [b.id] })
    const cookies = await login('caio')
    const payload = { fromProjectId: a.id, fromEngine: 'claude', toProjectName: 'B' }
    const ask = await app.inject({ method: 'POST', url: '/api/hermes/ask', cookies, payload: { ...payload, question: 'oi?' } })
    const task = await app.inject({ method: 'POST', url: '/api/orchestrator/dispatch', cookies, payload: { ...payload, description: 'oi' } })
    for (const res of [ask, task]) expect([res.statusCode, res.json()]).toEqual([403, { error: 'forbidden_project' }])
    expect(tasks().list()).toEqual([])
  })

  it('a própria rota recusa o serviço, sem depender do prefixo; sem autenticação ligada, aceita', async () => {
    const id = await dispatch()
    for (const [user, status] of [[{ kind: 'service' }, 403], [undefined, 200]] as const) {
      const solta = Fastify()
      solta.addHook('onRequest', async (req) => { req.authUser = user })
      registerTerminalStateRoutes(solta, { db, restart: { isShuttingDown: () => false }, wakeOffline: wake } as never)
      const res = await solta.inject({
        method: 'POST', url: `/api/projects/${a.id}/terminals/claude/wake-request`, payload: { projectId: b.id, action: 'leave', ids: [id] },
      })
      expect(res.statusCode).toBe(status)
      expect(tasks().get(id)?.parked).toBe(status === 200 ? 1 : 0)
      await solta.close()
    }
  })

  it('usuário com acesso só ao A: 403; com acesso aos dois: 200', async () => {
    const id = await dispatch()
    for (const action of ['wake', 'leave', 'cancel']) {
      expect((await post({ projectId: b.id, action, ids: [id] }, ana)).statusCode).toBe(403)
    }
    expect(started).toBe(0)
    expect(tasks().get(id)).toMatchObject({ status: 'queued', parked: 0 })
    expect((await post({ projectId: b.id, action: 'wake', ids: [id] }, bia)).statusCode).toBe(200)
    expect(started).toBe(1)
  })

  it('encerrando: 409 shutting_down e o pedido segue na fila', async () => {
    const id = await dispatch()
    manager.beginShutdown()
    for (const action of ['wake', 'leave', 'cancel']) {
      const res = await post({ projectId: b.id, action, ids: [id] })
      expect([res.statusCode, res.json().code]).toEqual([409, 'shutting_down'])
    }
    expect(tasks().get(id)).toMatchObject({ status: 'queued', parked: 0 })
  })

  it('os erros do acordar têm código e status próprios', async () => {
    const id = await dispatch()
    const wakeWith = async (body: object) => {
      const res = await post({ projectId: b.id, action: 'wake', ids: [id], ...body })
      return [res.statusCode, res.json().code ?? res.json().error]
    }
    expect(await wakeWith({ ids: [9999] })).toEqual([409, 'wake_gone'])
    expect(await wakeWith({ engine: 'codex' })).toEqual([400, 'wake_engine_unavailable'])
    broken = true
    expect(await wakeWith({})).toEqual([400, 'motor recusou'])
    broken = false
    createTerminalStateStore(db).recordUsageLimit(b.id, 'claude', { resetsAt: null, origin: 'operator' })
    expect(await wakeWith({ engine: 'claude' })).toEqual([409, 'wake_engine_blocked'])
    expect(started).toBe(0)
  })

  it('cancelar devolve o que fechou; sem sobrar nenhum, 409 already_delivered', async () => {
    const id = await dispatch()
    const res = await post({ projectId: b.id, action: 'cancel', ids: [id] })
    expect([res.statusCode, res.json()]).toEqual([200, { cancelled: [id], delivered: [] }])
    expect(broadcasts.filter((m) => m.type === 'task_update').at(-1).task).toMatchObject({ id, status: 'failed' })
    const entregue = await dispatch('outra')
    await post({ projectId: b.id, action: 'wake', ids: [entregue] })
    const tarde = await post({ projectId: b.id, action: 'cancel', ids: [entregue] })
    expect([tarde.statusCode, tarde.json().code]).toEqual([409, 'already_delivered'])
  })

  it('corpo inválido: 400', async () => {
    const ok = { projectId: b.id, action: 'leave', ids: [1] }
    for (const over of [{ projectId: 'x' }, { action: 'boot' }, { ids: [] }, { ids: 'todos' }, { ids: [1.5] }, { engine: 3 }]) {
      expect((await post({ ...ok, ...over })).statusCode).toBe(400)
    }
  })

  it('o aviso que sai no B, ou a fila do operador dele, atualiza o cartão de A', async () => {
    createTerminalStateStore(db).recordUsageLimit(b.id, 'claude', { resetsAt: null, origin: 'operator' })
    await dispatch()
    expect(shown(a.id)?.wakeRequests[0].engines).toMatchObject([{ blocked: 'usage_limit', operatorMessages: 0 }])
    const fora = await app.inject({ method: 'POST', url: `/api/projects/${b.id}/terminals/claude/limit`, cookies: admin, payload: { action: 'cancel' } })
    expect(fora.statusCode).toBe(200)
    await flushed()
    expect(shown(a.id)?.wakeRequests[0].engines).toMatchObject([{ blocked: null, operatorMessages: 0 }])
    const queued = await app.inject({ method: 'POST', url: `/api/projects/${b.id}/terminals/claude/queue`, cookies: admin, payload: { text: 'oi' } })
    expect(queued.statusCode).toBeLessThan(300)
    await flushed()
    expect(shown(a.id)?.wakeRequests[0].engines).toMatchObject([{ operatorMessages: 1 }])
  })

  it('o resultado que chega para o B offline, e o goal dele que para, atualizam o cartão de A', async () => {
    const c = createProjectsService(db).create({ name: 'C', path: mkdtempSync(join(tmpdir(), 'wor-c-')) })
    const store = createTerminalStateStore(db)
    const engine = () => shown(a.id)?.wakeRequests[0].engines[0]
    const doB = await app.inject({
      method: 'POST', url: '/api/orchestrator/dispatch', headers: bearer(),
      payload: { fromProjectId: b.id, fromEngine: 'claude', toProjectName: 'C', description: 'de B' },
    })
    store.startGoal(b.id, 'claude', 'testes verdes')
    store.setGoalStatus(b.id, 'claude', 'waiting')
    await dispatch()
    expect(engine()).toMatchObject({ goal: true, taskResults: 0 })
    // C sobe e termina a tarefa do B, que segue offline.
    expect((await app.inject({ method: 'POST', url: `/api/projects/${c.id}/sessions`, cookies: admin })).statusCode).toBeLessThan(300)
    await expect.poll(() => tasks().get(doB.json().id)?.status, { timeout: 5000, interval: 10 }).toBe('completed')
    await flushed()
    expect(engine()).toMatchObject({ goal: true, taskResults: 1 })
    // O × no aviso do B dispensa o resultado e pausa o goal que esperava por ele.
    expect((await app.inject({ method: 'DELETE', url: `/api/projects/${b.id}/terminals/claude/task-results`, cookies: admin })).statusCode).toBe(200)
    await flushed()
    expect(engine()).toMatchObject({ goal: false, taskResults: 0 })
  })

  it('excluir um terminal que devia um resultado ao B tira o resultado do cartão de A', async () => {
    const c = createProjectsService(db).create({ name: 'C', path: mkdtempSync(join(tmpdir(), 'wor-c-')) })
    const { id } = tasks().create(b.id, c.id, 'x', 'in_progress', 'claude')
    tasks().setResult(id, 'completed', 'ok')
    tasks().setNotify([id], 'pending')
    await dispatch()
    expect(shown(a.id)?.wakeRequests[0].engines).toMatchObject([{ taskResults: 1 }])
    expect((await app.inject({ method: 'DELETE', url: `/api/projects/${c.id}`, cookies: admin })).statusCode).toBe(204)
    await flushed()
    expect(shown(a.id)?.wakeRequests[0].engines).toMatchObject([{ taskResults: 0 }])
  })

  it('dois terminais offline com pedidos um ao outro: as publicações não se chamam em círculo', async () => {
    await dispatch()
    const volta = await app.inject({
      method: 'POST', url: '/api/orchestrator/dispatch', headers: bearer(),
      payload: { fromProjectId: b.id, fromEngine: 'claude', toProjectName: 'A', description: 'volta' },
    })
    expect(volta.statusCode).toBe(200)
    await flushed()
    expect([shown(a.id), shown(b.id)]).toMatchObject([{ wakeRequests: [{ projectId: b.id }] }, { wakeRequests: [{ projectId: a.id }] }])
    const n = broadcasts.length
    await new Promise((r) => setTimeout(r, 30))
    expect(broadcasts).toHaveLength(n)
  })

  it('excluir quem perguntou: a pergunta fecha como cancelada, a tarefa espera, e o B só recebe a tarefa', async () => {
    const c = createProjectsService(db).create({ name: 'C', path: mkdtempSync(join(tmpdir(), 'wor-c-')) })
    const request = async (from: Project, url: string, body: object) => {
      const res = await app.inject({ method: 'POST', url, headers: bearer(), payload: { fromProjectId: from.id, fromEngine: 'claude', toProjectName: 'B', ...body } })
      expect(res.statusCode).toBe(200)
      return tasks().list(1)[0].id
    }
    const pergunta = await request(a, '/api/hermes/ask', { question: 'qual a porta?' })
    const tarefa = await request(a, '/api/orchestrator/dispatch', { description: 'trabalho de A' })
    const deC = await request(c, '/api/orchestrator/dispatch', { description: 'trabalho de C' })
    await flushed()
    expect(shown(c.id)?.wakeRequests).toMatchObject([{ otherRequests: 2 }])

    expect((await app.inject({ method: 'DELETE', url: `/api/projects/${a.id}`, cookies: admin })).statusCode).toBe(204)
    await flushed()
    expect(tasks().get(pergunta)).toMatchObject({ kind: 'question', status: 'failed', result: CANCELLED_TEXT, notify: 'none' })
    expect(tasks().get(tarefa)).toMatchObject({ kind: 'task', status: 'queued', fromProjectId: null })
    // O painel de tarefas e o cartão de quem também espera pelo B ficam sabendo.
    expect(broadcasts.filter((m) => m.type === 'task_update').at(-1).task).toMatchObject({ id: pergunta, status: 'failed' })
    expect(shown(c.id)?.wakeRequests).toMatchObject([{ otherRequests: 1 }])

    const url = `/api/projects/${c.id}/terminals/claude/wake-request`
    expect((await app.inject({ method: 'POST', url, cookies: admin, payload: { projectId: b.id, action: 'wake', ids: [deC] } })).statusCode).toBe(200)
    await expect.poll(() => [tarefa, deC].map((id) => tasks().get(id)?.status), { timeout: 5000, interval: 10 }).toEqual(['completed', 'completed'])
    expect(tasks().get(pergunta)?.result).toBe(CANCELLED_TEXT)
  })

  it('excluir o B republica A sem o cartão; o cartão novo tira A de Assentados', async () => {
    const triage = createTriageStore(db)
    triage.update(1, a.id, { settled: true })
    await dispatch()
    expect(triage.get(1, a.id).settled).toBe(false)
    expect(shown(a.id)?.wakeRequests).toHaveLength(1)
    expect((await app.inject({ method: 'DELETE', url: `/api/projects/${b.id}`, cookies: admin })).statusCode).toBe(204)
    await flushed()
    expect(shown(a.id)?.wakeRequests).toEqual([])
  })
})
