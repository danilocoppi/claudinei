import { describe, it, expect, beforeEach } from 'vitest'
import { openDb, type Db } from '../src/db.js'
import { createProjectsService } from '../src/projects.js'
import { createTasksService } from '../src/tasks.js'
import { CANCELLED_TEXT } from '../src/delegate/chain.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let db: Db
let dir: string

beforeEach(() => {
  db = openDb(':memory:')
  dir = mkdtempSync(join(tmpdir(), 'claudinei-'))
})

describe('projects service', () => {
  it('cria e lista projeto com defaults', () => {
    const svc = createProjectsService(db)
    const p = svc.create({ name: 'Meu Projeto', path: dir })
    expect(p.id).toBeGreaterThan(0)
    expect(p.color).toBe('#7c5cff')
    expect(p.icon).toBe('📁')
    expect(p.favorite).toBe(false)
    expect(svc.list()).toHaveLength(1)
  })

  it('rejeita path inexistente', () => {
    const svc = createProjectsService(db)
    expect(() => svc.create({ name: 'X', path: '/nao/existe/xyz' })).toThrow(/diretório não existe/)
  })

  it('atualiza nome e cor', () => {
    const svc = createProjectsService(db)
    const p = svc.create({ name: 'A', path: dir })
    const upd = svc.update(p.id, { name: 'B', color: '#ff0000' })
    expect(upd.name).toBe('B')
    expect(upd.color).toBe('#ff0000')
  })

  it('remove projeto', () => {
    const svc = createProjectsService(db)
    const p = svc.create({ name: 'A', path: dir })
    svc.remove(p.id)
    expect(svc.list()).toHaveLength(0)
  })

  it('remover quem perguntou cancela as perguntas dele que esperam na fila; o resto fica', () => {
    const svc = createProjectsService(db)
    const tasks = createTasksService(db)
    const [a, b, c] = ['A', 'B', 'C'].map((name) => svc.create({ name, path: dir }).id)
    const ask = (from: number, kind: 'task' | 'question') => tasks.create(from, b, 'x', 'queued', 'claude', undefined, { kind }).id
    const [pergunta, tarefa, entregue, deC] = [ask(a, 'question'), ask(a, 'task'), ask(a, 'question'), ask(c, 'question')]
    tasks.markInProgress(entregue)
    expect(svc.remove(a)).toEqual([pergunta])
    expect(tasks.get(pergunta)).toMatchObject({ status: 'failed', result: CANCELLED_TEXT, notify: 'none', fromProjectId: null })
    expect(tasks.get(tarefa)).toMatchObject({ status: 'queued', fromProjectId: null })
    expect(tasks.get(entregue)).toMatchObject({ status: 'in_progress' })
    expect(tasks.get(deC)).toMatchObject({ status: 'queued', fromProjectId: c })
  })

  it('persiste a estrela sem alterar nome, pasta ou ordem', () => {
    const svc = createProjectsService(db)
    const p = svc.create({ name: 'A', path: dir })
    expect(svc.setFavorite(p.id, true)?.favorite).toBe(true)
    expect(svc.list()[0]).toMatchObject({ id: p.id, name: 'A', path: dir, sortOrder: p.sortOrder, favorite: true })
    expect(svc.setFavorite(p.id, false)?.favorite).toBe(false)
    expect(svc.setFavorite(9999, true)).toBeUndefined()
  })
})
