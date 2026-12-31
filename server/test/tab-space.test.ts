import { spawnSync } from 'node:child_process'
import { it, expect } from 'vitest'

const mount = 'mount -t tmpfs -o size=148M tmpfs /mnt'
const canMount = spawnSync('unshare',['-rm','sh','-c',mount]).status === 0
if (!canMount) console.warn('Ensaio do disco de abas pulado, unshare -rm com tmpfs indisponível')
it.skipIf(!canMount)('adia em disco de 148 MiB com banco de 39 MiB e permite nova gravação e abertura', () => {
  const result = spawnSync('unshare',['-rm','sh','-ec',mount+'; exec node --import tsx --input-type=module'], {
    encoding:'utf8', input:`
    import assert from 'node:assert/strict'
    import { openDb } from './src/db.ts'
    import { legacyTabs } from './test/helpers/legacy-tabs.ts'
    import { tabMigrationStatus } from './src/tabs/migrate.ts'
    const file = '/mnt/synthetic.db'
    const old = legacyTabs(file)
    old.exec("WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<4900) INSERT INTO tasks(from_project_id,to_project_id,from_engine,requested_engine,to_engine,description,result,status) SELECT 11,22,'claude','codex','codex','synthetic',hex(zeroblob(4000)),'completed' FROM seq")
    old.close()
    for(let i=0;i<2;i++){
      const db = openDb(file)
      assert.equal(tabMigrationStatus(db),'legacy')
      db.exec("UPDATE projects SET name='ok'")
      db.close()
    }
    ` })
  expect(result.status,result.stderr).toBe(0)
  expect(result.stderr).toContain('espaço')
})
