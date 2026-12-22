import { describe, it, expect, beforeEach, vi } from 'vitest'
import { openDb, type Db } from '../src/db.js'
import { createProjectsService, type Project } from '../src/projects.js'
import { createTasksService } from '../src/tasks.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let db: Db
let p1: Project
let p2: Project

beforeEach(() => {
  db = openDb(':memory:')
  const projects = createProjectsService(db)
  p1 = projects.create({ name: 'Alpha', path: mkdtempSync(join(tmpdir(), 'tm-')) })
  p2 = projects.create({ name: 'Beta', path: mkdtempSync(join(tmpdir(), 'tm-')) })
})

describe('tasks service', () => {
  it('create sem status explícito grava como queued (default) e retorna o id gerado', () => {
    const svc = createTasksService(db)
    const { id } = svc.create(p1.id, p2.id, 'faça algo')
    expect(id).toBeGreaterThan(0)
    const [task] = svc.list()
    expect(task.status).toBe('queued')
    expect(task.result).toBeNull()
  })

  it('create com status explícito grava o status pedido (ex.: in_progress na entrega imediata)', () => {
    const svc = createTasksService(db)
    const { id } = svc.create(p1.id, p2.id, 'faça algo', 'in_progress')
    expect(id).toBeGreaterThan(0)
    const [task] = svc.list()
    expect(task.status).toBe('in_progress')
  })

  it('create aceita fromProjectId nulo (despacho sem origem conhecida)', () => {
    const svc = createTasksService(db)
    const { id } = svc.create(null, p2.id, 'faça algo')
    expect(id).toBeGreaterThan(0)
    const [task] = svc.list()
    expect(task.fromProjectId).toBeNull()
    expect(task.fromProjectName).toBeNull()
  })

  it('setResult atualiza status e result', () => {
    const svc = createTasksService(db)
    const { id } = svc.create(p1.id, p2.id, 'faça algo')
    svc.setResult(id, 'completed', 'feito!')
    const [task] = svc.list()
    expect(task.status).toBe('completed')
    expect(task.result).toBe('feito!')
  })

  it('setResult aceita status failed', () => {
    const svc = createTasksService(db)
    const { id } = svc.create(p1.id, p2.id, 'faça algo')
    svc.setResult(id, 'failed', 'deu erro')
    const [task] = svc.list()
    expect(task.status).toBe('failed')
    expect(task.result).toBe('deu erro')
  })

  it('list retorna as tarefas mais novas primeiro, com nomes dos projetos', () => {
    const svc = createTasksService(db)
    svc.create(p1.id, p2.id, 'primeira')
    svc.create(p2.id, p1.id, 'segunda')
    const list = svc.list()
    expect(list).toHaveLength(2)
    expect(list[0].description).toBe('segunda')
    expect(list[0].fromProjectName).toBe('Beta')
    expect(list[0].toProjectName).toBe('Alpha')
    expect(list[1].description).toBe('primeira')
    expect(list[1].fromProjectName).toBe('Alpha')
    expect(list[1].toProjectName).toBe('Beta')
    expect(typeof list[0].createdAt).toBe('string')
    expect(typeof list[0].updatedAt).toBe('string')
  })

  it('list respeita o limit', () => {
    const svc = createTasksService(db)
    for (let i = 0; i < 5; i++) svc.create(p1.id, p2.id, `t${i}`)
    expect(svc.list(2)).toHaveLength(2)
  })

  describe('nextQueued / markInProgress', () => {
    it('nextQueued retorna undefined quando não há queued para o projeto', () => {
      const svc = createTasksService(db)
      svc.create(p1.id, p2.id, 'em progresso', 'in_progress')
      expect(svc.nextQueued(p2.id)).toBeUndefined()
    })

    it('nextQueued retorna a mais antiga (FIFO) entre várias queued do mesmo alvo', () => {
      const svc = createTasksService(db)
      const first = svc.create(p1.id, p2.id, 'primeira')
      svc.create(p1.id, p2.id, 'segunda')
      const next = svc.nextQueued(p2.id)
      expect(next?.id).toBe(first.id)
      expect(next?.description).toBe('primeira')
      expect(next?.status).toBe('queued')
    })

    it('nextQueued ignora queued de outro projeto alvo', () => {
      const svc = createTasksService(db)
      svc.create(p1.id, p2.id, 'para beta')
      expect(svc.nextQueued(p1.id)).toBeUndefined()
    })

    it('markInProgress promove o status e não afeta outras tarefas', () => {
      const svc = createTasksService(db)
      const { id } = svc.create(p1.id, p2.id, 'primeira')
      const { id: id2 } = svc.create(p1.id, p2.id, 'segunda')
      svc.markInProgress(id)
      expect(svc.get(id)?.status).toBe('in_progress')
      expect(svc.get(id2)?.status).toBe('queued')
      // a promovida não é mais retornada por nextQueued; a próxima passa a ser a segunda
      expect(svc.nextQueued(p2.id)?.id).toBe(id2)
    })
  })
})

describe('engine de quem despachou/executou (colaboração entre engines do mesmo projeto)', () => {
  it('create grava fromEngine; setToEngine grava a executora; ambos voltam em list/get', () => {
    const svc = createTasksService(db)
    const { id } = svc.create(p1.id, p2.id, 'tarefa', 'queued', 'claude')
    expect(svc.get(id)?.fromEngine).toBe('claude')
    expect(svc.get(id)?.toEngine).toBeNull()
    svc.setToEngine(id, 'codex')
    const task = svc.get(id)!
    expect(task.fromEngine).toBe('claude')
    expect(task.toEngine).toBe('codex')
    expect(svc.list()[0]).toMatchObject({ fromEngine: 'claude', toEngine: 'codex' })
  })

  it('create sem fromEngine → null (operador/desconhecida)', () => {
    const svc = createTasksService(db)
    const { id } = svc.create(null, p2.id, 'tarefa')
    expect(svc.get(id)?.fromEngine).toBeNull()
  })
})

describe('pedidos guardados para um terminal offline', () => {
  it('linha antiga é task sem marca', () => {
    const svc = createTasksService(db)
    const info = db.prepare(`INSERT INTO tasks (from_project_id, to_project_id, description, status) VALUES (?, ?, 'antiga', 'queued')`).run(p1.id, p2.id)
    expect(svc.get(Number(info.lastInsertRowid))).toMatchObject({ kind: 'task', parked: 0, wakeError: null, askLevel: null })
  })

  it('create grava o tipo e o nível da pergunta; sem opts é task', () => {
    const svc = createTasksService(db)
    const { id } = svc.create(p1.id, p2.id, 'qual a porta?', 'queued', 'claude', undefined, { kind: 'question', askLevel: 2 })
    expect(svc.get(id)).toMatchObject({ kind: 'question', askLevel: 2, parked: 0, wakeError: null, rootTaskId: id })
    expect(svc.get(svc.create(p1.id, p2.id, 'faça').id)).toMatchObject({ kind: 'task', askLevel: null })
  })

  it('queuedWithOrigin exclui as marcadas e as sem origem; queuedTo inclui todas', () => {
    const svc = createTasksService(db)
    const a = svc.create(p1.id, p2.id, 'a').id
    const marcada = svc.create(p1.id, p2.id, 'marcada').id
    const semOrigem = svc.create(null, p2.id, 'sem origem').id
    const outroAlvo = svc.create(p2.id, p1.id, 'outro alvo').id
    const entregue = svc.create(p1.id, p2.id, 'entregue').id
    svc.park([marcada, entregue])
    svc.markInProgress(entregue)
    expect(svc.queuedWithOrigin().map((t) => t.id)).toEqual([a, outroAlvo])
    expect(svc.queuedTo(p2.id).map((t) => t.id)).toEqual([a, marcada, semOrigem])
    // "Deixar na fila" só esconde o cartão: a marcada segue entregável.
    svc.markInProgress(a)
    expect(svc.nextQueued(p2.id)).toMatchObject({ id: marcada, parked: 1 })
  })

  it('setWakeError grava e limpa o motivo só dos ids dados', () => {
    const svc = createTasksService(db)
    const a = svc.create(p1.id, p2.id, 'a').id
    const b = svc.create(p1.id, p2.id, 'b').id
    const c = svc.create(p1.id, p2.id, 'c').id
    svc.setWakeError([a, b], 'spawn codex ENOENT')
    expect([a, b, c].map((id) => svc.get(id)?.wakeError)).toEqual(['spawn codex ENOENT', 'spawn codex ENOENT', null])
    svc.setWakeError([a], null)
    expect([a, b].map((id) => svc.get(id)?.wakeError)).toEqual([null, 'spawn codex ENOENT'])
  })

  it('clearWakeErrors limpa o motivo só do que espera na fila daquele destino', () => {
    const svc = createTasksService(db)
    const ids = [svc.create(p1.id, p2.id, 'a').id, svc.create(null, p2.id, 'b').id, svc.create(p2.id, p1.id, 'outro destino').id]
    const cancelada = svc.create(p1.id, p2.id, 'cancelada').id
    svc.setWakeError([...ids, cancelada], 'spawn codex ENOENT')
    svc.cancelQueued(cancelada)
    svc.clearWakeErrors(p2.id)
    expect([...ids, cancelada].map((id) => svc.get(id)?.wakeError)).toEqual([null, null, 'spawn codex ENOENT', 'spawn codex ENOENT'])
  })

  it('as consultas da fila usam o índice parcial, sem varrer as tarefas encerradas', () => {
    const svc = createTasksService(db)
    const sqls: string[] = []
    const spy = vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => { sqls.push(sql); return { all: () => [] } }) as never)
    svc.queuedWithOrigin(); svc.queuedTo(1)
    spy.mockRestore()
    expect(sqls).toHaveLength(2)
    for (const sql of sqls) {
      const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(sql.includes('?') ? [1] : [])) as { detail: string }[]
      expect(plan.map((r) => r.detail).join('\n')).toContain('USING INDEX idx_tasks_queued')
    }
  })

  it('requeue devolve à fila com o motivo e desmarca parked', () => {
    const svc = createTasksService(db)
    const { id } = svc.create(p1.id, p2.id, 'faça algo')
    svc.park([id])
    svc.markInProgress(id)
    svc.setToEngine(id, 'codex')
    expect(svc.requeue(id, 'spawn codex ENOENT')).toBe(true)
    expect(svc.get(id)).toMatchObject({ status: 'queued', toEngine: null, parked: 0, wakeError: 'spawn codex ENOENT' })
    expect(db.prepare('SELECT started_at FROM tasks WHERE id=?').get(id)).toEqual({ started_at: null })
    expect(svc.nextQueued(p2.id)?.id).toBe(id)
  })

  it('requeue apaga o uso da tentativa que morreu: o da entrega de verdade ainda pode ser gravado', () => {
    const svc = createTasksService(db)
    const { id } = svc.create(p1.id, p2.id, 'faça algo')
    svc.markInProgress(id)
    db.prepare(`UPDATE tasks SET usage_json='{"input":1}' WHERE id=?`).run(id)
    svc.requeue(id, 'morreu')
    expect(db.prepare('SELECT usage_json FROM tasks WHERE id=?').get(id)).toEqual({ usage_json: null })
  })

  it('markInProgress limpa o motivo da falha anterior: o pedido entregue não carrega erro velho', () => {
    const svc = createTasksService(db)
    const { id } = svc.create(p1.id, p2.id, 'faça algo')
    svc.setWakeError([id], 'spawn codex ENOENT')
    svc.markInProgress(id)
    expect(svc.get(id)).toMatchObject({ status: 'in_progress', wakeError: null })
  })

  it('requeue só devolve a que está em andamento', () => {
    const svc = createTasksService(db)
    const naFila = svc.create(p1.id, p2.id, 'na fila').id
    const feita = svc.create(p1.id, p2.id, 'feita', 'in_progress').id
    svc.setResult(feita, 'completed', 'ok')
    expect(svc.requeue(naFila, 'x')).toBe(false)
    expect(svc.requeue(feita, 'x')).toBe(false)
    expect(svc.get(naFila)?.wakeError).toBeNull()
    expect(svc.get(feita)).toMatchObject({ status: 'completed', result: 'ok', wakeError: null })
  })

  it('cancelQueued só fecha a que está na fila', () => {
    const svc = createTasksService(db)
    const naFila = svc.create(p1.id, p2.id, 'na fila').id
    const entregue = svc.create(p1.id, p2.id, 'entregue').id
    svc.markInProgress(entregue)
    expect(svc.cancelQueued(naFila)).toBe(true)
    expect(svc.cancelQueued(entregue)).toBe(false)
    expect(svc.cancelQueued(naFila)).toBe(false)
    expect(svc.get(naFila)).toMatchObject({ status: 'failed', result: 'cancelled by the operator' })
    expect(svc.get(entregue)).toMatchObject({ status: 'in_progress', result: null })
  })
})
