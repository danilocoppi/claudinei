import Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { closeSync, copyFileSync, mkdirSync, rmdirSync, openSync, renameSync, lstatSync, rmSync, statfsSync, statSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Db } from '../db.js'

export const pendingCopy = (path: string) => path + '.tabs-v1-pending'

function cleanup(path: string) {
  const dir = path + '.restore-tabs-v1'
  if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error('restauração insegura')
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    rmSync(pendingCopy(path) + suffix, { force: true })
    rmSync(join(dir, 'restored.db') + suffix, { force: true })
  }
  if (existsSync(dir)) rmdirSync(dir)
}

/** A cópia já nasce privada. VACUUM inclui inclusive o WAL confirmado. */
export function backupTabs(db: Db, path: string): string {
  cleanup(path)
  const space = statfsSync(dirname(path))
  const bytes = statSync(path).size + (statSync(path + '-wal', { throwIfNoEntry: false })?.size ?? 0)
  if (space.bavail * space.bsize < bytes * 4 + 1024 * 1024)
    throw Error('espaço livre insuficiente para cópia, restauração e checkpoint')
  const backup = pendingCopy(path)
  closeSync(openSync(backup, 'wx', 0o600))
  try {
    db.exec(`VACUUM INTO '${backup.replaceAll("'", "''")}'`)
    const dir = path + '.restore-tabs-v1'
    mkdirSync(dir, { mode: 0o700 })
    try {
      const restore = join(dir, 'restored.db')
      copyFileSync(backup, restore)
      // No SQLite empacotado o integrity_check em readonly não verifica CHECK.
      // Abrir apenas o descarte para escrita, nunca o arquivo reservado para volta.
      const copy = new Database(restore, { fileMustExist: true })
      try {
        if (copy.pragma('integrity_check', { simple: true }) !== 'ok') throw Error('integridade da cópia')
        const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").pluck().all() as string[]
        for (const name of tables) {
          const sql = `SELECT count(*) FROM "${name.replaceAll('"', '""')}"`
          if (copy.prepare(sql).pluck().get() !== db.prepare(sql).pluck().get()) throw Error('contagem da cópia')
        }
      } finally { copy.close() }
    } finally { rmSync(dir, { recursive: true, force: true }) }
    return backup
  } catch (error) {
    cleanup(path)
    throw error
  }
}

// O marcador transacional terminal_tabs distingue a interrupção antes e depois
// do commit. Só o arquivo conferido da migração confirmada ganha nome definitivo.
export function finishBackup(db: Db, path: string) {
  const file = pendingCopy(path)
  if (!existsSync(file)) return
  try {
    try { db.pragma('wal_checkpoint(TRUNCATE)') }
    catch (err) {
      if ((err as {code?:string}).code !== 'SQLITE_FULL') throw err
      rmSync(file)
      console.warn('[claudinei] Sem espaço no checkpoint de abas. Cópia liberada para concluir a gravação.')
      db.pragma('wal_checkpoint(TRUNCATE)')
      return
    }
    const final = path + '.tabs-v1-' + randomUUID()
    renameSync(file, final)
    console.info('[claudinei] Cópia anterior à migração de abas:', final)
  } catch (err) {
    console.warn('[claudinei] Migração de abas confirmada, confira o checkpoint e a cópia.', err)
  }
}
