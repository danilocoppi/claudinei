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
    expect(rest).not.toHaveBeenCalled()
    projects = [1]
    expect(await attempt()).toBe(200)
    expect(rest).toHaveBeenCalledOnce()
  } finally {
    await app.close()
    db.close()
  }
})
