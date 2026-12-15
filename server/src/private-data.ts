import { chmodSync, lstatSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

/** Só o armazenamento próprio. Nunca altera o pai de um caminho personalizado. */
export function protectData(home: string, db: string, uploads: string) {
  if (process.platform === 'win32') return
  const root = join(home, '.claudinei')
  const ownDb = db === join(root, 'claudinei.db')
  const ownUploads = uploads === join(root, 'uploads')
  if (!ownDb && !ownUploads) return
  function restrict(path: string, directory: boolean) {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat) return
    if (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) {
      throw new Error(`Armazenamento privado inválido: ${path}`)
    }
    const mode = directory ? 0o700 : 0o600
    if ((stat.mode & 0o777) !== mode) chmodSync(path, mode)
  }
  mkdirSync(root, { recursive: true, mode: 0o700 })
  restrict(root, true)
  if (ownUploads) restrict(uploads, true)
  if (ownDb) for (const suffix of ['', '-wal', '-shm']) restrict(db + suffix, false)
}
