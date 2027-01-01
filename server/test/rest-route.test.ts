import { EventEmitter } from 'node:events'
import { createProjectsService } from '../src/projects.js'
import { createSessionManager } from '../src/claude/manager.js'
import { it, expect, vi } from 'vitest'
import Fastify from 'fastify'
import { openDb } from '../src/db.js'
import { registerSessionRoutes } from '../src/routes/sessions.js'
import { loadConfig } from '../src/config.js'
import type { SessionManager } from '../src/claude/manager.js'

it('nega repouso com fila, agendamento próximo, tarefa, limite ou acesso revogado', async () => {
  const db = openDb(':memory:')
  db.exec("INSERT INTO projects(id,name,path) VALUES(1,'P','/tmp/P')")
  const app = Fastify()
  const rest = vi.fn()
  const manager = {
    rest,
    get: () => ({ localId: 'a', projectId: 1, engine: 'codex', status: 'idle', engineSessionId: 'c' }),
  } as unknown as SessionManager
  let projects = [1]
  app.addHook('onRequest', async (req) => {
    req.authUser = { kind: 'user', id: 1, username: 'u', isAdmin: false, projectIds: projects }
  })
  registerSessionRoutes(app, { manager, db, config: loadConfig({}) })
  const attempt = async () => (await app.inject({ method: 'POST', url: '/api/sessions/a/rest' })).statusCode
  try {
    for (const sql of [
      "INSERT INTO operator_queue(project_id,engine,position,text) VALUES(1,'codex',1,'test')",
      "INSERT INTO schedules(project_id,name,task,cadence,next_run_at) VALUES(1,'n','t','{}',datetime('now','+3 minutes'))",
      "INSERT INTO tasks(from_project_id,to_project_id,description,status) VALUES(1,1,'x','in_progress')",
      "INSERT INTO terminal_state(project_id,engine,limit_action) VALUES(1,'codex','armed')",
    ]) {
      db.exec('BEGIN')
      db.exec(sql)
      expect(await attempt()).toBe(409)
      db.exec('ROLLBACK')
    }
    projects = []
    expect(await attempt()).toBe(403)
    expect((await app.inject({ method: "PUT", url: "/api/codex-auto-rest", payload: { minutes: 15 } })).statusCode).toBe(403)
    expect(rest).not.toHaveBeenCalled()
    projects = [1]
    expect(await attempt()).toBe(200)
    expect(rest).toHaveBeenCalledOnce()
  } finally {
    await app.close()
    db.close()
  }
})

it('repouso automático começa desligado, respeita inatividade contínua e para ao desativar', async () => {
  const db = openDb(':memory:')
  const project = createProjectsService(db).create({ name: 'P', path: process.cwd() })
  const session = Object.assign(new EventEmitter(), {
    status: 'idle', sessionId: 'c', start: vi.fn(), send: vi.fn(), rest: vi.fn(async () => {}),
    runningTool: false,
  })
  const manager = createSessionManager({ db, broadcast() {}, sessionFactory: () => session as never })
  const app = Fastify()
  registerSessionRoutes(app, { manager, db, config: loadConfig({}) })
  const url = '/api/codex-auto-rest'
  for(const engine of ["kimi","opencode"]){
    const endpoint="/api/"+engine+"-auto-rest"
    expect((await app.inject(endpoint)).json()).toEqual({minutes:15})
    expect((await app.inject({method:"PUT",url:endpoint,payload:{minutes:0}})).statusCode).toBe(200)
    expect((await app.inject(endpoint)).json()).toEqual({minutes:0})
  }
  const put = (minutes: number) => app.inject({ method: 'PUT', url, payload: { minutes } })
  try {
    expect((await app.inject(url)).json()).toEqual({ minutes: 0 })
    expect((await put(1)).statusCode).toBe(400)
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    manager.start(project, { engine: 'codex' })
    const minute = 60_000
    await vi.advanceTimersByTimeAsync(120 * minute)
    expect(session.rest).not.toHaveBeenCalled()
    expect((await put(15)).json()).toEqual({ minutes: 15 })
    await vi.advanceTimersByTimeAsync(14 * minute)
    session.status = 'working'
    session.emit('status', session.status)
    await vi.advanceTimersByTimeAsync(2 * minute)
    session.status = 'idle'
    session.emit('status', session.status)
    await vi.advanceTimersByTimeAsync(14 * minute)
    session.runningTool = true
    await vi.advanceTimersByTimeAsync(2 * minute)
    session.runningTool = false
    expect(session.rest).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(minute)
    expect(session.rest).toHaveBeenCalledOnce()
    await put(0)
    await vi.advanceTimersByTimeAsync(30 * minute)
    expect(session.rest).toHaveBeenCalledOnce()
  } finally {
    await app.close()
    vi.useRealTimers()
    db.close()
  }
})
