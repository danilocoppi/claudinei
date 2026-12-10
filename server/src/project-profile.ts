import { getEngine } from './engine/index.js'
import type { ProjectProfile } from './projects.js'

/**
 * Perfil (Claude) do terminal (docs/superpowers/specs/2026-12-10-perfil-projeto-design.md):
 * modelo e effort das conversas Claude novas que não pedem outro, e o modelo dos subagentes.
 */

/** Modelos aceitos para os subagentes; fora deles (ou ausente) = herdar o do chat. */
export const SUBAGENT_MODELS = ['sonnet', 'haiku', 'opus'] as const

/** Variável que o `claude` lê para escolher o modelo dos subagentes. */
export const SUBAGENT_MODEL_VAR = 'CLAUDE_CODE_SUBAGENT_MODEL'

/**
 * Valida o corpo do PATCH do perfil contra as opções do motor Claude (as mesmas do seletor da
 * sessão). Chave ausente = não mexe; `null`/`''` = padrão; `'auto'` no effort e `'inherit'` nos
 * subagentes também. O `ultracode` fica de fora: vale só por sessão (a flag do launch não o
 * aceita). Devolve null quando algum valor é inválido.
 */
export function parseProfilePatch(body: unknown): Partial<ProjectProfile> | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  const b = body as Record<string, unknown>
  const caps = getEngine('claude').capabilities()
  const out: Partial<ProjectProfile> = {}
  const field = (key: keyof ProjectProfile, allowed: readonly string[], defaults: readonly string[]): boolean => {
    const v = b[key]
    if (v === undefined) return true
    if (v === null || v === '' || (typeof v === 'string' && defaults.includes(v))) { out[key] = null; return true }
    if (typeof v !== 'string' || !allowed.includes(v)) return false
    out[key] = v
    return true
  }
  const models = caps.models.filter((m) => m !== '')
  const efforts = caps.efforts.filter((e) => e !== 'auto' && e !== 'ultracode')
  const ok = field('claudeModel', models, [])
    && field('claudeEffort', efforts, ['auto'])
    && field('subagentModel', SUBAGENT_MODELS, ['inherit'])
  return ok ? out : null
}
