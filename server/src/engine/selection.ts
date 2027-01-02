import {incompatible,packageVersion,unsupported} from './opencode/version.js'
import { effortsForModel } from '../../../shared/engine-options.js'
import { CODEX_EFFORTS } from '../../../shared/codex-models.js'
import { UserError } from '../user-error.js'
import { codexMetadata, validModel } from './codex/codex-metadata.js'
import { blockedClaudeModel } from '../claude/models.js'
import { getEngine } from './registry.js'
import { binAvailable } from './available.js'

type Choice = { catalogRevision?: string; model?: string | null; effort?: string | null }
export const installedEngine = (id: string) => binAvailable(getEngine(id).bin())

/** Não preenche padrões nem altera a escolha. A geração é interna ao processo. */
export function checkSelection(id: string, choice: Choice, opts: {
  installed?: (id: string) => boolean
  epoch?: number
} = {}) {
  const engine = getEngine(id)
  if(id==='opencode'&&incompatible(packageVersion(engine.bin())))throw unsupported()
  if (opts.installed && !opts.installed(id))
    throw new UserError('engine_missing', 'O motor não está instalado.')
  const snapshot = id === 'codex' ? codexMetadata.selection() : undefined
  if ((snapshot && choice.catalogRevision !== undefined && choice.catalogRevision !== codexMetadata.revision()) ||
      snapshot?.rejected || (opts.epoch !== undefined && opts.epoch !== snapshot?.epoch))
    throw new UserError('engine_account_changed', 'Confira a conta do Codex e reabra a sessão antes de enviar.')
  const c = snapshot?.catalog ?? engine.capabilities()
  const { model, effort } = choice
  const known = !!snapshot?.identified && c.catalogConfirmed
  if ((model != null && typeof model !== 'string') || (effort != null && typeof effort !== 'string'))
    throw new UserError('model_unavailable', 'Confira o modelo e o esforço.')
  if (id === 'claude' && blockedClaudeModel(model))
    throw new UserError('model_unavailable', 'O Fable está bloqueado no Claudinei. Escolha outro modelo.')
  const missing = model ? !c.models.includes(model) : c.configuredIssue?.reason === 'not_listed'
  // A ausência numa lista parcial não comprova remoção. Continua obrigatório
  // validar a sintaxe dos argumentos que podem chegar à linha de comando.
  const allowedOutside = snapshot ? !known && validModel(model)
    // O modelo ACP só viaja em JSON. A sessão valida contra as escolhas dela antes de enviar.
    : engine.acp ? /^[^\x00-\x1f]{1,200}$/.test(model ?? '')
    : id === 'claude' ? /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}(?:\[1m\])?$/.test(model ?? '')
    : (id === 'opencode' || id === 'kimi') && /^[a-zA-Z0-9][\w.-]*\/[\w./:-]+$/.test(model ?? '')
  if (missing && !(model ? allowedOutside : !known))
    throw new UserError('model_unavailable', 'Modelo indisponível. Confira as opções do motor e escolha outro modelo.')
  if (effort != null && effort !== '' && effort !== 'auto') {
    const selected = model || c.defaultModel || ''
    const options = snapshot && (!model || !c.modelOptions?.[selected]) && !known
      ? CODEX_EFFORTS : effortsForModel(c, selected)
    if (!options.includes(effort) && !((engine.acp || id==="kimi") && /^[a-z0-9_-]{1,40}$/.test(effort)))
      throw new UserError('effort_not_supported', 'O esforço não é suportado por este modelo.', { effort, model: selected || id })
  }
  return snapshot?.epoch
}

export function selectionError(e: unknown) {
  return e instanceof UserError && ['engine_missing','engine_account_changed','model_unavailable','effort_not_supported'].includes(e.code)
}

// Não há entrega em curso quando essas verificações barram a abertura ou
// o envio. Preservar a fila até a próxima oportunidade, sem repetir em laço.
export function transientSelection(error: unknown) {
  return error instanceof UserError && (error.code === 'engine_missing' || error.code === 'engine_account_changed')
}
