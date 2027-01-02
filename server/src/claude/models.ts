import type { Db } from '../db.js'

/**
 * Modelos do Claude que o Claudinei usa. O Fable fica de fora por decisão do dono: uma conversa
 * esquecida nele gasta uma cota à parte sem ninguém notar. Módulo sem dependências do motor: o
 * banco, a sessão e o registry o importam sem fechar ciclo.
 */
export const CLAUDE_MODELS = ['opus', 'sonnet', 'haiku'] as const

/** Apelido, nome completo ou `best`, o apelido da CLI para o modelo mais capaz (pode ser o Fable). */
export function blockedClaudeModel(model: string | null | undefined): boolean {
  return /fable|^best(?:\[|$)/i.test(model ?? '')
}

/**
 * A lista que a própria CLI aplica. Sem ela, um `/model fable` digitado no chat ou no terminal
 * troca o modelo sem passar pelo servidor. Um modelo de outra família já aceito pelo servidor
 * (provedor próprio) entra na lista da sessão que o pediu.
 */
export function claudeModelArgs(model?: string): string[] {
  const own = model && !blockedClaudeModel(model) && !CLAUDE_MODELS.some(family => model.includes(family)) ? [model] : []
  return ['--settings', JSON.stringify({ availableModels: [...CLAUDE_MODELS, ...own], enforceAvailableModels: true })]
}

const plain = (model: string) => model.replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '')

/**
 * Quem respondeu não é quem o operador escolheu? `expected` é o modelo que a escolha
 * representava quando o processo subiu: um apelido (`opus`) não diz a versão, e a CLI pode
 * cair para uma anterior sozinha (filtro de segurança).
 */
export function modelDiffers(chosen: string | null | undefined, expected: string | null | undefined, answered: string | null | undefined): boolean {
  if (!answered || chosen?.startsWith('opusplan')) return false // o opusplan alterna de propósito
  if (expected && plain(expected) !== plain(answered)) return true
  const choice = plain(chosen ?? '')
  if ((CLAUDE_MODELS as readonly string[]).includes(choice)) return !answered.includes(choice)
  return choice.startsWith('claude-') && choice !== plain(answered)
}

/** O que foi gravado com um modelo hoje bloqueado passa para o Opus: recusá-lo impediria de retomar a conversa. */
export function migrateBlockedModels(db: Db): void {
  const columns = [
    ['sessions', 'model', "engine='claude'"],
    ['terminal_tabs', 'model', "engine='claude'"],
    ['schedules', 'model', "(engine='claude' OR engine IS NULL)"],
    ['projects', 'claude_model', '1'],
  ] as const
  for (const [table, column, scope] of columns) {
    if (!db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`).get(column)) continue
    const { changes } = db.prepare(`UPDATE ${table} SET ${column}='opus'
      WHERE ${scope} AND (${column} LIKE '%fable%' OR ${column} LIKE 'best' OR ${column} LIKE 'best[%')`).run()
    if (changes) console.warn(`[claudinei] modelo bloqueado (Fable) trocado por Opus em ${table}: ${changes}`)
  }
}
