import type { CodexCredits } from '../../../../shared/codex-credits.js'
import type { Db } from '../../db.js'

export function readCredits(body: unknown): CodexCredits | undefined {
  const data = body as any
  const bucket = data?.rateLimitsByLimitId?.codex ?? data?.rateLimits
  const credits = bucket?.credits ?? data?.rateLimits?.credits
  const blocked = bucket?.spendControlReached === true || data?.rateLimits?.spendControlReached === true
  const unlimited = credits?.unlimited === true
  const raw = credits?.balance
  const value = typeof raw === 'string' && raw.trim() ? Number(raw) : raw
  const balance = !unlimited && Number.isFinite(value) ? value : null
  if (balance === null && !unlimited && !blocked) return
  return { balance, unlimited, blocked }
}

const HOUR = 3_600_000

export function createCreditHistory(db: Db) {
  db.exec(`CREATE TABLE IF NOT EXISTS codex_balance (
    account TEXT NOT NULL, at INTEGER NOT NULL, balance REAL NOT NULL,
    PRIMARY KEY(account, at)
  )`)
  const save = db.prepare('INSERT OR REPLACE INTO codex_balance VALUES (?, ?, ?)')
  const prune = db.prepare('DELETE FROM codex_balance WHERE at < ?')
  const list = db.prepare('SELECT at, balance FROM codex_balance WHERE account = ? AND at >= ? AND at <= ? ORDER BY at')
  return (account: string, balance: number, now: number): CodexCredits['history'] => {
    const start = now - 168 * HOUR
    prune.run(start)
    save.run(account, now, balance)
    const rows = list.all(account, start, now) as { at: number; balance: number }[]
    if (rows.length < 2) return
    // Uma recarga não apaga quedas anteriores. Entre consultas só vemos a variação líquida.
    let decrease = 0
    let covered = 0
    for (let i = 1; i < rows.length; i++) {
      decrease += Math.max(0, rows[i - 1].balance - rows[i].balance)
      covered += Math.min(3 * 60_000, rows[i].at - rows[i - 1].at)
    }
    const hours = (now - rows[0].at) / HOUR
    if (hours < 24 || decrease === 0 || covered < 0.8 * hours * HOUR) return { hours, decrease }
    const perDay = decrease * 24 / hours
    return { hours, decrease, perDay, daysLeft: Math.max(0, balance) / perDay }
  }
}
