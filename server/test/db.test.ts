import { describe, it, expect } from 'vitest'
import { openDb } from '../src/db.js'
import { createTasksService } from '../src/tasks.js'
import Database from 'better-sqlite3'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('openDb', () => {
  it('cria schema com tabelas projects e sessions', () => {
    const db = openDb(':memory:')
    const tables = db
      .prepare(`SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`)
      .all() as { name: string }[]
    const names = tables.map((t) => t.name)
    expect(names).toContain('projects')
    expect(names).toContain('sessions')
    expect(names).toContain('tasks')
  })

  // O UNIQUE saiu de propósito: dois terminais na mesma pasta são dois projetos.
  // Quem impede duplicata acidental é o aviso do modal, não o banco.
  it('aceita duas entradas com o mesmo path', () => {
    const db = openDb(':memory:')
    const ins = db.prepare(`INSERT INTO projects (name, path, color, icon) VALUES (?, ?, ?, ?)`)
    ins.run('A', '/tmp/a', '#fff', '📁')
    expect(() => ins.run('B', '/tmp/a', '#fff', '📁')).not.toThrow()
  })

  it('migra um banco antigo: tarefas sem as colunas da cadeia listam com parent/root/depth nulos', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'claudinei-db-')), 'old.db')
    const old = new Database(file)
    old.exec(`CREATE TABLE projects (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, path TEXT NOT NULL, color TEXT NOT NULL DEFAULT '#fff', icon TEXT NOT NULL DEFAULT 'x', created_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, from_project_id INTEGER, to_project_id INTEGER NOT NULL, description TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', result TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
      INSERT INTO projects (name, path) VALUES ('A', '/tmp/a');
      INSERT INTO tasks (to_project_id, description) VALUES (1, 'antiga');`)
    old.close()
    const db = openDb(file)
    const [t] = createTasksService(db).list()
    expect(t).toMatchObject({ description: 'antiga', parentTaskId: null, rootTaskId: null, depth: null })
    db.close()
  })
})
