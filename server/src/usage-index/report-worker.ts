import Database from 'better-sqlite3'
import { buildUsageReport } from './report.js'

type Request = { id: number; file: string; options: Parameters<typeof buildUsageReport>[1] }
process.on('message', ({ id, file, options }: Request) => {
  try {
    const db = new Database(file, { readonly: true, fileMustExist: true })
    try {
      // options.tariffs é o mesmo instantâneo usado pela chave do cache no processo pai.
      const report = db.transaction(() => buildUsageReport(db, { ...options, now: new Date(options.now) }))()
      process.send?.({ id, report })
    } finally {
      db.close()
    }
  } catch {
    process.send?.({ id, error: true })
  }
})
