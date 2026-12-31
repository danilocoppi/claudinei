/** node --import tsx server/scripts/verify-tab-migration.ts · exige o objeto Git de 499b9db. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openDb } from '../src/db.js'
import { tabMigrationStatus } from '../src/tabs/migrate.js'
import { ownLatestThread, recordThread } from '../src/project-threads.js'
import { createTerminalStateStore } from '../src/restart/terminal-state.js'
import { createOperatorQueueStore } from '../src/queue/operator-queue.js'
import { createUndoStore } from '../src/undo/store.js'
import { createTasksService } from '../src/tasks.js'
import { resolveDefault } from '../src/tabs/store.js'
import { legacyTabs } from '../test/helpers/legacy-tabs.js'

const root = resolve(import.meta.dirname, '../..')
const base = '499b9db8924c6c663499a4cbba56b7d8a6deec56'
const dir = mkdtempSync(join(tmpdir(), 'volta-abas-'))
try {
  const input = execFileSync('git', ['archive', base, 'server/src', 'server/package.json', 'shared', 'package.json'],
    { cwd: root, maxBuffer: 32 * 1024 * 1024 })
  execFileSync('tar', ['-xf', '-'], { cwd: dir, input })
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir')
  const file = join(dir, 'legacy.db')
  legacyTabs(file).close()
  const current = openDb(file)
  assert.equal(tabMigrationStatus(current), 'ready')
  recordThread(current, 11, 'codex', 'depois')
  createTerminalStateStore(current).setPrefs(11, 'codex', { autostart: false })
  createOperatorQueueStore(current).setPaused(11, 'codex', null)
  createUndoStore(current).addNote(11, 'codex', ['b.ts'])
  createTasksService(current).create(11,22,'nova','queued','claude',undefined,{requestedEngine:'codex'})
  current.close()

  execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import assert from 'node:assert/strict'
    import { createTasksService } from './server/src/tasks.ts'
    import { openDb } from './server/src/db.ts'
    import { recordThread, ownLatestThread } from './server/src/project-threads.ts'
    import { createTerminalStateStore } from './server/src/restart/terminal-state.ts'
    import { createOperatorQueueStore } from './server/src/queue/operator-queue.ts'
    import { createUndoStore } from './server/src/undo/store.ts'
    const db = openDb('legacy.db')
    const tasks = createTasksService(db)
    const sent = tasks.nextQueued(22,['codex'])
    assert.equal(sent.description,'nova')
    tasks.markInProgress(sent.id)
    tasks.setToEngine(sent.id,'codex')
    tasks.create(11,22,'velha','queued','claude',undefined,{requestedEngine:'codex'})
    const state = createTerminalStateStore(db), queue = createOperatorQueueStore(db), undo = createUndoStore(db)
    assert.equal(ownLatestThread(db,11,'codex'), 'depois')
    assert.equal(state.get(11,'codex').autostart, false)
    assert.equal(queue.state(11,'codex').paused, false)
    assert.deepEqual(undo.takeNote(11,'codex'), ['a.ts','b.ts'])
    recordThread(db,11,'codex','antiga')
    state.setPrefs(11,'codex',{autostart:true})
    queue.setPaused(11,'codex','manual')
    queue.add(11,'codex','terceira')
    undo.addNote(11,'codex',['c.ts'])
    undo.addNote(11,'codex',['d.ts'])
    db.prepare("INSERT INTO projects(name,path,engines) VALUES ('antigo','/fixture',?)").run(JSON.stringify(['kimi']))
    db.close()
  `], { cwd: dir, env: { ...process.env, HOME: dir } })
  const again = openDb(file)
  assert.equal(tabMigrationStatus(again), 'ready')
  const tasks = createTasksService(again)
  const tabId = resolveDefault(again,22,'codex')
  assert.ok(tabId)
  assert.equal(tasks.inProgressFor(22,'codex',tabId)[0].description,'nova')
  const sent = tasks.nextForTabs(22,[{engine:'codex',tabId,extra:false}])!
  assert.equal(sent.description,'velha')
  assert.equal(sent.fromTabId, resolveDefault(again,11,'claude'))
  assert.ok(tasks.markInProgress(sent.id,'codex',tabId))
  assert.equal(tasks.get(sent.id)?.toTabId,tabId)
  assert.equal(ownLatestThread(again, 11, 'codex'), 'antiga')
  assert.equal(createTerminalStateStore(again).get(11, 'codex').autostart, true)
  assert.equal(createOperatorQueueStore(again).state(11, 'codex').paused, true)
  assert.deepEqual(createUndoStore(again).takeNote(11, 'codex'), ['c.ts', 'd.ts'])
  assert.equal(again.prepare("SELECT count(*) FROM operator_queue WHERE tab_id IS NOT NULL").pluck().get(), 3)
  assert.equal(again.prepare("SELECT engine FROM terminal_tabs WHERE project_id=34").pluck().get(), 'kimi')
  assert.deepEqual(again.pragma('foreign_key_check'), [])
  again.close()
  console.log('Atual → 499b9db → atual OK')

  const large = join(dir, 'large.db')
  const old = legacyTabs(large)
  old.exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<12500)
    INSERT INTO tasks(from_project_id,to_project_id,from_engine,requested_engine,to_engine,description,result,status)
    SELECT 11,22,'claude','codex','codex','synthetic',hex(zeroblob(4000)),'completed' FROM seq`)
  old.close()
  const bytes = statSync(large).size
  const start = performance.now()
  const db = openDb(large)
  const migrated = performance.now()
  assert.equal(tabMigrationStatus(db), 'ready')
  assert.equal(db.prepare('SELECT count(*) FROM tasks WHERE to_tab_id IS NOT NULL').pluck().get(), 12501)
  db.close()
  const boot = performance.now()
  const next = openDb(large)
  const end = performance.now()
  assert.equal(tabMigrationStatus(next), 'ready')
  const reusable = Number(next.pragma('freelist_count', { simple: true })) * Number(next.pragma('page_size', { simple: true }))
  next.close()
  console.log({ bytes, reusable, after: statSync(large).size, migrationMs: Math.round(migrated - start), bootMs: Math.round(end - boot) })
} finally {
  rmSync(dir, { recursive: true, force: true })
}
