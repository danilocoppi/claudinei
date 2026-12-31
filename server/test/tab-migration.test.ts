import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, type Db } from '../src/db.js'
import { ownLatestThread, recordThread } from '../src/project-threads.js'
import { createTerminalStateStore } from '../src/restart/terminal-state.js'
import { createOperatorQueueStore } from '../src/queue/operator-queue.js'
import { createUndoStore } from '../src/undo/store.js'
import { tabMigrationStatus } from '../src/tabs/migrate.js'
import { createTasksService } from '../src/tasks.js'
import { legacyTabs } from './helpers/legacy-tabs.js'
import { isTabAddress } from '../../shared/terminal-tabs.js'

let dir: string, file: string
const opened: Db[] = []
function track(db: Db) { opened.push(db); return db }
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'm1b-'))
  file = join(dir, "teste's.db")
})
afterEach(() => {
  vi.restoreAllMocks()
  for (const db of opened.splice(0)) if (db.open) db.close()
  rmSync(dir, { recursive: true, force: true })
})
const rows = (db: Db) => db.prepare('SELECT * FROM terminal_tabs ORDER BY project_id, engine').all() as
  { project_id: number; engine: string; tab_id: string }[]
const id = (db: Db, p = 11, e = 'codex') =>
  db.prepare('SELECT tab_id FROM terminal_tabs WHERE project_id=? AND engine=? AND is_default=1').pluck().get(p, e)
const scalar = (db: Db, sql: string) => db.prepare(sql).pluck().get()
const backup = () => readdirSync(dir).filter(f => f.includes('.tabs-v1-'))
const mirrors = ['project_threads', 'terminal_state', 'operator_queue_state', 'undo_notes']
function verify(db: Db) {
  const tabs = rows(db)
  expect(tabs.map(t => [t.project_id, t.engine])).toEqual([
    [11, 'claude'], [11, 'codex'], [11, 'futuro'], [11, 'kimi'], [22, 'codex'], [22, 'outro'], [33, 'claude'],
  ])
  for (const t of tabs) expect(isTabAddress({ projectId: t.project_id, tabId: t.tab_id })).toBe(true)
  expect(tabs[0]).toMatchObject({ model: 'modelo', effort: 'high', state: 'stopped', sort_order: 0 })
  expect(scalar(db, 'SELECT engines FROM projects WHERE id=11')).toBe('["claude","futuro"]')
  expect(ownLatestThread(db, 11, 'codex')).toBe('atual')
  expect(ownLatestThread(db, 22, 'codex')).toBe('outra')
  for (const table of mirrors) {
    const expected = db.prepare(`SELECT l.*,t.tab_id FROM ${table} l JOIN terminal_tabs t USING(project_id,engine)
      ORDER BY l.rowid`).all()
    const actual = db.prepare(`SELECT * FROM ${table}_v2 ORDER BY rowid`).all()
    expect(actual).toHaveLength(expected.length)
    expect(actual).toEqual(expect.arrayContaining(expected))
  }
  for (const table of ['sessions', 'operator_queue', 'operator_marks', 'undo_turns', 'undo_runs', 'side_threads', 'visual_pages']) {
    expect(db.prepare(`SELECT tab_id FROM ${table} WHERE project_id=11`).pluck().all())
      .toEqual(table === 'operator_queue' ? [id(db), id(db)] : [id(db)])
  }
  expect(scalar(db, 'SELECT tab_id FROM sessions WHERE project_id=22')).toBe(id(db, 22))
  expect(db.prepare('SELECT from_tab_id,requested_tab_id,to_tab_id,status FROM tasks ORDER BY id').raw().all())
    .toEqual([[id(db, 11, 'claude'), id(db, 22), id(db, 22, 'outro'), 'in_progress'], [null, null, null, 'queued']])
  expect(db.prepare('SELECT tab_id FROM schedules ORDER BY id').pluck().all()).toEqual([id(db), null])
  expect(db.pragma('foreign_key_check')).toEqual([])
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
}
it('migra o WAL, preserva os pares desligados e restaura a cópia em outra pasta', () => {
  const old = track(legacyTabs(file))
  const db = track(openDb(file))
  verify(db)
  const first = rows(db)
  old.close()
  db.close()
  const again = track(openDb(file))
  verify(again)
  expect(rows(again)).toEqual(first)
  expect(backup()).toHaveLength(1)
  const copy = join(dir, backup()[0])
  expect(statSync(copy).mode & 0o777).toBe(0o600)
  mkdirSync(join(dir, 'restore'))
  const restored = join(dir, 'restore', 'copy.db')
  copyFileSync(copy, restored)
  const before = track(new Database(restored))
  expect(scalar(before, "SELECT count(*) FROM sqlite_master WHERE name='terminal_tabs'")).toBe(0)
  expect(before.pragma('integrity_check', { simple: true })).toBe('ok')
  expect(scalar(before, 'SELECT count(*) FROM project_threads')).toBe(4)
  before.close()
  verify(track(openDb(restored)))
})

it('cria abas para novos motores, mantém a visibilidade e reserva IDs após exclusão', () => {
  const db = track(openDb(':memory:'))
  db.exec(`INSERT INTO projects(id,name,path,engines) VALUES(11,'novo','/x','["codex"]')`)
  const first = id(db)
  expect(first).toBeTruthy()
  db.exec(`UPDATE projects SET engines='["kimi"]'; UPDATE projects SET engines='["codex","kimi"]'`)
  expect(rows(db)).toHaveLength(2)
  expect(id(db)).toBe(first)
  db.exec(`INSERT INTO sessions(local_id,project_id,status,engine) VALUES ('s',11,'stopped','terceiro')`)
  expect(scalar(db, 'SELECT tab_id FROM sessions')).toBe(id(db, 11, 'terceiro'))
  db.exec('DELETE FROM projects')
  expect(scalar(db, `SELECT count(*) FROM terminal_tabs WHERE state='removed'`)).toBe(3)
  expect(() => db.exec("UPDATE terminal_tabs SET state='stopped'")).toThrow()
  expect(() => db.exec('DELETE FROM terminal_tabs')).toThrow()
})

it('reflete inserção, conflito, mudança de destino e exclusão do código legado', () => {
  legacyTabs(file).close()
  const db = track(openDb(file))
  recordThread(db, 11, 'codex', 'antiga')
  expect(scalar(db, 'SELECT thread_id FROM project_threads_v2 ORDER BY seq DESC')).toBe('antiga')
  createTerminalStateStore(db).setPrefs(11, 'codex', { autostart: false })
  expect(scalar(db, 'SELECT autostart FROM terminal_state_v2')).toBe(0)
  createOperatorQueueStore(db).setPaused(11, 'codex', null)
  expect(scalar(db, 'SELECT paused FROM operator_queue_state_v2')).toBe(0)
  const undo = createUndoStore(db)
  undo.addNote(11, 'codex', ['b.ts'])
  expect(scalar(db, 'SELECT files FROM undo_notes_v2')).toBe('["a.ts","b.ts"]')
  expect(undo.takeNote(11, 'codex')).toEqual(['a.ts', 'b.ts'])
  expect(scalar(db, 'SELECT count(*) FROM undo_notes_v2')).toBe(0)
  db.exec(`UPDATE tasks SET to_engine=NULL WHERE id=1;
    UPDATE schedules SET engine='kimi' WHERE id=1`)
  expect(scalar(db, 'SELECT to_tab_id FROM tasks WHERE id=1')).toBeNull()
  expect(scalar(db, 'SELECT tab_id FROM schedules WHERE id=1')).toBe(id(db, 11, 'kimi'))
  db.exec("UPDATE tasks SET to_engine='novo' WHERE id=1")
  expect(scalar(db, 'SELECT to_tab_id FROM tasks WHERE id=1')).toBe(id(db, 22, 'novo'))
  db.exec('DELETE FROM projects WHERE id=11')
  expect(scalar(db, 'SELECT from_tab_id FROM tasks WHERE id=1')).toBeNull()
  expect(db.pragma('foreign_key_check')).toEqual([])
})

it('continua com o esquema antigo e aviso se não consegue gravar a cópia', () => {
  legacyTabs(file).close()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => { })
  const original = Database.prototype.exec
  vi.spyOn(Database.prototype, 'exec').mockImplementation(function (this: Db, sql: string) {
    if (/VACUUM INTO/i.test(sql)) throw new Error('ENOSPC')
    return original.call(this, sql)
  })
  const db = track(openDb(file))
  expect(warn).toHaveBeenCalled()
  expect(tabMigrationStatus(db)).toBe('legacy')
  db.exec('SAVEPOINT delegacao')
  const tasks = createTasksService(db)
  const {id} = tasks.create(11,22,'sem migração','queued','claude',undefined,{requestedEngine:'codex'})
  expect(tasks.nextForTabs(22,[{engine:'codex',extra:false}])?.id).toBe(id)
  expect(tasks.markInProgress(id,'codex')).toBe(true)
  expect(tasks.openAncestorOrigins(id)).toEqual([11])
  tasks.setResult(id,'completed','ok')
  tasks.setNotify([id],'pending')
  expect(tasks.pendingNotifyFor(11,'claude').map(t=>t.id)).toEqual([id])
  db.exec('ROLLBACK TO delegacao; RELEASE delegacao')
  expect(scalar(db, "SELECT count(*) FROM sqlite_master WHERE name='terminal_tabs'")).toBe(0)
  expect(backup()).toHaveLength(0)
  expect(ownLatestThread(db, 11, 'codex')).toBe('atual')
  createTerminalStateStore(db).setPrefs(11, 'codex', { autoResume: true })
  vi.restoreAllMocks()
  db.close()
  verify(track(openDb(file)))
})

it.each([
  'CREATE TABLE terminal_tabs', 'WITH pairs AS', 'ALTER TABLE sessions ADD COLUMN tab_id',
  'ALTER TABLE tasks ADD COLUMN to_tab_id', ...mirrors.map(table => 'CREATE TABLE ' + table + '_v2'),
  'CREATE TRIGGER IF NOT EXISTS tabs_project_insert',
])('interrupção depois de %s desfaz o lote e permite repetir', step => {
  legacyTabs(file).close()
  vi.spyOn(console, 'warn').mockImplementation(() => { })
  const original = Database.prototype.exec
  vi.spyOn(Database.prototype, 'exec').mockImplementation(function (this: Db, sql: string) {
    const result = original.call(this, sql)
    if (sql.includes(step)) throw Error(step)
    return result
  })
  const db = track(openDb(file))
  expect(tabMigrationStatus(db)).toBe('legacy')
  expect(scalar(db, "SELECT count(*) FROM sqlite_master WHERE name LIKE '%_v2' OR name='terminal_tabs'")).toBe(0)
  expect(scalar(db, "SELECT count(*) FROM pragma_table_info('sessions') WHERE name='tab_id'")).toBe(0)
  expect(ownLatestThread(db, 11, 'codex')).toBe('atual')
  db.close()
  vi.restoreAllMocks()
  verify(track(openDb(file)))
  expect(backup()).toHaveLength(1)
})

it('separa duas abas nas tabelas novas e lê somente a padrão nas APIs de par', () => {
  legacyTabs(file).close()
  const db = track(openDb(file))
  db.exec(`INSERT INTO terminal_tabs(project_id,engine,name,sort_order,is_default) VALUES (11,'codex','codex',7,0);
    INSERT INTO operator_queue(project_id,engine,position,text,tab_id)
      SELECT 11,'codex',0,'vizinha',tab_id FROM terminal_tabs WHERE is_default=0;
    INSERT INTO terminal_state_v2(tab_id,project_id,engine,goal_criterion)
      SELECT tab_id,11,'codex','vizinha' FROM terminal_tabs WHERE is_default=0;
    INSERT INTO project_threads_v2(tab_id,project_id,engine,thread_id,seq)
      SELECT tab_id,11,'codex','vizinha',100 FROM terminal_tabs WHERE is_default=0;
    INSERT INTO undo_notes_v2(tab_id,project_id,engine,files)
      SELECT tab_id,11,'codex','["vizinha"]' FROM terminal_tabs WHERE is_default=0;
    INSERT INTO operator_queue_state_v2(tab_id,project_id,engine,paused)
      SELECT tab_id,11,'codex',0 FROM terminal_tabs WHERE is_default=0;`)
  const state = createTerminalStateStore(db)
  expect(state.list()).toHaveLength(1)
  expect(state.get(11, 'codex').goalCriterion).toBe('meta')
  expect(ownLatestThread(db, 11, 'codex')).toBe('atual')
  expect(createUndoStore(db).takeNote(11, 'codex')).toEqual(['a.ts'])
  expect(scalar(db, 'SELECT files FROM undo_notes_v2')).toBe('["vizinha"]')
  expect(createOperatorQueueStore(db).state(11, 'codex').paused).toBe(true)
  const queue = createOperatorQueueStore(db)
  expect(queue.list(11, 'codex').map(item => item.text)).toEqual(['primeira', 'segunda'])
  expect(queue.takeFirst(11, 'codex')?.text).toBe('primeira')
  expect(scalar(db, 'SELECT text FROM operator_queue WHERE position=0')).toBe('vizinha')
  db.exec("UPDATE terminal_state_v2 SET goal_criterion='v2' WHERE goal_criterion='meta'")
  expect(state.get(11, 'codex').goalCriterion).toBe('v2')
})

it('recusa vínculos cruzados e conserva histórico sem motor identificável', () => {
  const old = legacyTabs(file)
  old.exec(`INSERT INTO sessions(local_id,project_id,engine,status) VALUES('sem',11,'','stopped');
    INSERT INTO undo_notes VALUES(11,'','[]')`)
  old.close()
  const db = track(openDb(file))
  expect(scalar(db, "SELECT tab_id FROM sessions WHERE local_id='sem'")).toBeNull()
  expect(scalar(db, "SELECT files FROM undo_notes WHERE engine=''")).toBe('[]')
  expect(() => db.prepare("UPDATE sessions SET tab_id=? WHERE local_id='s1'").run(id(db, 22))).toThrow()
  expect(() => db.prepare("INSERT INTO tasks(to_project_id,to_engine,to_tab_id,description) VALUES(11,'codex',?,'x')")
    .run(id(db, 11, 'claude'))).toThrow()
})

it('acompanha o perfil Claude padrão e protege a posse da conversa ativa', () => {
  const db = track(openDb(':memory:'))
  db.exec(`INSERT INTO projects(id,name,path) VALUES(11,'a','/fixture'),(22,'b','/fixture');
    UPDATE projects SET claude_model='modelo',claude_effort='high' WHERE id=11;
    UPDATE terminal_tabs SET local_id='s',engine_session_id='mesma',generation='g',state='active' WHERE project_id=11`)
  expect(rows(db)[0]).toMatchObject({ model: 'modelo', effort: 'high' })
  expect(() => db.exec(`UPDATE terminal_tabs SET local_id='outro',engine_session_id='mesma',
    generation='g2',state='raw' WHERE project_id=22`)).toThrow()
  expect(() => db.exec(`UPDATE terminal_tabs SET local_id='s',engine_session_id=NULL,
    generation='g2',state='raw' WHERE project_id=22`)).toThrow()
})

it('uma cópia desatualizada impede a migração mesmo com as mesmas contagens', () => {
  const other = track(legacyTabs(file))
  const original = Database.prototype.exec
  vi.spyOn(console, 'warn').mockImplementation(() => { })
  vi.spyOn(Database.prototype, 'exec').mockImplementation(function (this: Db, sql: string) {
    const result = original.call(this, sql)
    if (/VACUUM INTO/i.test(sql)) other.prepare("UPDATE tasks SET description='novo' WHERE id=1").run()
    return result
  })
  const db = track(openDb(file))
  expect(scalar(db, "SELECT count(*) FROM sqlite_master WHERE name='terminal_tabs'")).toBe(0)
  expect(scalar(db, 'SELECT description FROM tasks WHERE id=1')).toBe('novo')
  expect(backup()).toHaveLength(0)
})

it.each(['contagem', 'integridade'])('recusa antes do primeiro ALTER se a restauração falhar em %s', problem => {
  legacyTabs(file).close()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => { })
  const original = Database.prototype.exec
  vi.spyOn(Database.prototype, 'exec').mockImplementation(function (this: Db, sql: string) {
    const result = original.call(this, sql)
    if (/VACUUM INTO/i.test(sql)) {
      const copy = new Database(join(dir, backup()[0]))
      if (problem === 'contagem') copy.exec('DELETE FROM project_threads')
      else copy.exec("PRAGMA ignore_check_constraints = ON; UPDATE operator_marks SET state='invalid'")
      copy.close()
    }
    return result
  })
  const db = track(openDb(file))
  expect(warn.mock.calls[0]?.[1]).toMatchObject({ message: problem + ' da cópia' })
  expect(scalar(db, "SELECT count(*) FROM sqlite_master WHERE name='terminal_tabs'")).toBe(0)
  expect(backup()).toHaveLength(0)
})

it('limpa apenas os próprios temporários após interrupção e registra uma única cópia', () => {
  legacyTabs(file).close()
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  for (const suffix of ['.tabs-v1-pending', '.tabs-v1-pending-journal', '.tabs-v1-outro']) copyFileSync(file, file + suffix)
  for (const suffix of ['.restore-tabs-v1', '.restore-tabs-outro']) mkdirSync(file + suffix)
  track(openDb(file)).close()
  track(openDb(file)).close()
  const names = readdirSync(dir)
  expect(names.filter(n => /pending|restore-tabs-v1/.test(n))).toEqual([])
  expect(names.filter(n => n.endsWith('outro'))).toHaveLength(2)
  const final = backup().filter(n => !n.endsWith('outro'))
  expect(final).toHaveLength(1)
  expect(info.mock.calls.filter(c => c.join(' ').includes(join(dir,final[0])))).toHaveLength(1)
})

it('trunca WAL e libera a cópia antes de repetir um checkpoint sem espaço', () => {
  legacyTabs(file).close()
  const pragma = Database.prototype.pragma
  let calls = 0
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(Database.prototype,'pragma').mockImplementation(function(this:Db, sql:string, opts?: any) {
    if (/wal_checkpoint\(TRUNCATE\)/i.test(sql) && ++calls === 1) throw Object.assign(Error('disco'), {code:'SQLITE_FULL'})
    return pragma.call(this,sql,opts)
  })
  const db = track(openDb(file))
  expect(tabMigrationStatus(db)).toBe('ready')
  expect(calls).toBe(2)
  expect(backup()).toHaveLength(0)
  expect(statSync(file+'-wal').size).toBe(0)
})

it('preserva órfãos sem criar aba e relata as tabelas', () => {
  const old = legacyTabs(file)
  old.exec("PRAGMA foreign_keys=OFF; INSERT INTO user_projects VALUES (999,11); UPDATE project_threads SET project_id=999 WHERE thread_id='antiga'")
  old.close()
  const warn = vi.spyOn(console,'warn').mockImplementation(()=>{})
  const db = track(openDb(file))
  expect(tabMigrationStatus(db)).toBe('ready')
  expect(scalar(db,'select count(*) from project_threads_v2')).toBe(3)
  expect(scalar(db,'select count(*) from project_threads')).toBe(4)
  expect(id(db,999)).toBeUndefined()
  expect(warn.mock.calls.flat().join(' ')).toMatch(/user_projects.*1/)
  expect(warn.mock.calls.flat().join(' ')).toMatch(/project_threads.*1/)
})

it.each(['foreign_key_check','espelho'])('rejeita nova inconsistência de %s', fault => {
  legacyTabs(file).close()
  const exec = Database.prototype.exec
  vi.spyOn(console,'warn').mockImplementation(()=>{})
  vi.spyOn(Database.prototype,'exec').mockImplementation(function(this:Db,sql:string){
    const result = exec.call(this,sql)
    if (sql.includes('CREATE TABLE project_threads_v2')) {
      if (fault === 'espelho') exec.call(this,'UPDATE project_threads_v2 SET seq=999')
      else exec.call(this,"CREATE TABLE bad (x REFERENCES projects(id) DEFERRABLE INITIALLY DEFERRED); INSERT INTO bad VALUES(999)")
    }
    return result
  })
  const db = track(openDb(file))
  expect(tabMigrationStatus(db)).toBe('legacy')
  expect(vi.mocked(console.warn).mock.calls[0][1]).toMatchObject({ message: expect.stringMatching(fault === 'espelho' ? /incompleta/ : /chaves estrangeiras/) })
})

it('sync tira chave antiga e o boot reconcilia projetos e reinstala gatilhos', () => {
  legacyTabs(file).close()
  const db = track(openDb(file))
  db.exec(`UPDATE project_threads SET thread_id='renomeada' WHERE thread_id='atual';
    DROP TRIGGER tabs_project_insert; DROP TRIGGER tabs_project_update; DROP TRIGGER tabs_project_delete;
    INSERT INTO projects(id,name,path) VALUES(88,'sem','/sem'); DELETE FROM projects WHERE id=33;
    UPDATE projects SET engines='["codex","kimi"]' WHERE id=22`)
  expect(scalar(db,"SELECT count(*) FROM project_threads_v2 WHERE thread_id='atual'")).toBe(0)
  db.close()
  const next = track(openDb(file))
  expect(id(next,88,'claude')).toBeTruthy()
  expect(id(next,22,'kimi')).toBeTruthy()
  expect(scalar(next,'SELECT state FROM terminal_tabs WHERE project_id=33')).toBe('removed')
  next.exec("INSERT INTO projects(id,name,path) VALUES(89,'novo','/novo')")
  expect(id(next,89,'claude')).toBeTruthy()
})
