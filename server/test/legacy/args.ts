import {OPENCODE_EFFORTS} from '../../src/engine/opencode/opencode-args.js'
export interface KimiTurnArgs {
  model?: string
  prompt: string
  resumeSessionId?: string
}

const KIMI_FIXED = ['--output-format', 'stream-json']

export function buildTurnArgs(opts: KimiTurnArgs): string[] {
  const args: string[] = []
  if (opts.resumeSessionId) args.push('-r', opts.resumeSessionId)
  if (opts.model) args.push('-m', opts.model)
  // O prompt é VALOR de `-p`, então um texto começando com '-' não vira flag.
  return [...args, ...KIMI_FIXED, '-p', opts.prompt]
}

interface TurnArgs { model?: string; effort?: string; prompt: string; title?: string }

const FIXED = ['run', '--format', 'json', '--auto']

function optionArgs(opts: TurnArgs): string[] {
  const args: string[] = []
  if (opts.model) args.push('-m', opts.model)
  if (opts.effort && OPENCODE_EFFORTS.includes(opts.effort)) args.push('--variant', opts.effort)
  return args
}

// Prompt vai como ÚLTIMO argv (posicional message), após '--' para não ser lido
// como flag. spawn não usa shell → sem escaping.
export function buildRunArgs(opts: TurnArgs): string[] {
  const title = opts.title ? ['--title', opts.title] : []
  return [...FIXED, ...title, ...optionArgs(opts), '--', opts.prompt]
}

export function buildResumeArgs(sessionId: string, opts: TurnArgs): string[] {
  return [...FIXED, '-s', sessionId, ...optionArgs(opts), '--', opts.prompt]
}

/**
 * Ajusta os args de um turno do `opencode run` (os de `buildRunArgs`/
 * `buildResumeArgs`, que terminam em `-- <prompt>`). Insere antes desse `--`:
 * - `forkSourceId`: `--fork -s <origem>`, só na 1ª mensagem da cópia nativa.
 *   O `--fork` é booleano e não aceita ponto de corte: copia a conversa toda,
 *   e o id da cópia só sai no primeiro turno.
 * - `readOnly`: `--agent plan` (o agente que não edita), em todo turno.
 * Sem nenhum campo, devolve os args iguais. Não altera o array recebido.
 */
export function openCodeBranchArgs(args: string[], o: { forkSourceId?: string; readOnly?: boolean }): string[] {
  const extra: string[] = []
  if (o.forkSourceId) extra.push('--fork', '-s', o.forkSourceId)
  if (o.readOnly) extra.push('--agent', 'plan')
  if (!extra.length) return [...args]
  // O separador é o `--` antes do prompt (o último argumento); procurar a partir
  // do penúltimo evita confundir com um prompt que seja ele mesmo "--".
  const sep = args.lastIndexOf('--', args.length - 2)
  if (sep === -1) return [...args, ...extra]
  return [...args.slice(0, sep), ...extra, ...args.slice(sep)]
}
