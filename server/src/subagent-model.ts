import type { Db } from './db.js'

/**
 * Modelo dos subagentes do perfil (Claude) do terminal. Módulo sem dependências do motor: a
 * sessão do Claude o importa sem fechar ciclo com o registry das engines.
 */

/** Modelos aceitos para os subagentes; fora deles (ou ausente) = herdar o do chat. */
export const SUBAGENT_MODELS = ['sonnet', 'haiku', 'opus'] as const

/** Variável que o `claude` lê para escolher o modelo dos subagentes. */
export const SUBAGENT_MODEL_VAR = 'CLAUDE_CODE_SUBAGENT_MODEL'

/**
 * O modelo dos subagentes gravado no perfil do terminal, lido na hora de subir o processo (a
 * mudança vale para as conversas abertas depois). Undefined = herdar (sem a variável).
 */
export function subagentModelOf(db: Db, projectId: number): string | undefined {
  const r = db.prepare('SELECT subagent_model AS m FROM projects WHERE id = ?').get(projectId) as { m: string | null } | undefined
  const m = r?.m
  return m && (SUBAGENT_MODELS as readonly string[]).includes(m) ? m : undefined
}

/**
 * O ambiente do `claude` com o modelo dos subagentes do perfil. Sem modelo (herdar), a chave
 * sai: uma variável que o serviço tenha no ambiente não pode valer no lugar do "herdar".
 */
export function withSubagentModel(env: NodeJS.ProcessEnv, model: string | undefined): NodeJS.ProcessEnv {
  const out = { ...env }
  if (model) out[SUBAGENT_MODEL_VAR] = model
  else delete out[SUBAGENT_MODEL_VAR]
  return out
}
