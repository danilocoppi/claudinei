import type { Db } from './db.js'

/** Prazo padrão (minutos) de um cartão de permissão antes de ser negado sozinho. */
export const DEFAULT_PERMISSION_TIMEOUT_MIN = 15

/** Key-value simples persistido no SQLite (settings global do app). */
export function createSettingsService(db: Db) {
  return {
    get(key: string): string | undefined {
      const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key) as { value: string } | undefined
      return row?.value
    },
    set(key: string, value: string): void {
      db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value)
    },
    getCodexRestMinutes(): number {
      const n = Number(this.get('codexRestMinutes'))
      return [15, 30, 60, 120].includes(n) ? n : 0
    },
    /** Sem preferência mantém o agente nativo. "0" e o antigo valor vazio são Off explícito. */
    getAutoCompactPct(): number | null {
      const raw = this.get('autoCompactPct')
      const pct = Number(raw)
      return Number.isInteger(pct) && pct >= 0 && pct <= 95 ? pct : null
    },
    /** Última lista de slash commands vista num evento init (para o autocomplete do chat). */
    getSlashCommands(): string[] {
      const raw = this.get('slash_commands')
      if (!raw) return []
      try { const v = JSON.parse(raw); return Array.isArray(v) ? v : [] } catch { return [] }
    },
    setSlashCommands(cmds: string[]): void {
      this.set('slash_commands', JSON.stringify(cmds))
    },
    /** Prazo global dos cartões de permissão, em minutos (chave `permissionTimeoutMinutes`). Ausente ou torto → o padrão. */
    getPermissionTimeoutMin(): number {
      const n = Number(this.get('permissionTimeoutMinutes'))
      return Number.isInteger(n) && n > 0 ? n : DEFAULT_PERMISSION_TIMEOUT_MIN
    },
  }
}

export type SettingsService = ReturnType<typeof createSettingsService>
