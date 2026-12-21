import type { ChatItem } from '../types'
import { isInterruptMarker } from './history'

// O rollout concatena blocos sem separador. Consome só os avisos conhecidos
// no início, sem procurar tags dentro de exemplos ou instruções.
const INTERNAL_NOTICE = /^\s*(?:<(command_sessions|current_time_reminder)>[^<>]*<\/\1>|<tools>\s*(?:(?:Added|Removed) deferred tool namespaces:|Deferred tool namespaces:)[\s\S]*?<\/tools>)\s*/

export function stripEngineNotices(text: string): string {
  if (/^\[Image: original \d+x\d+, displayed at \d+x\d+\. Multiply coordinates by \d+(?:\.\d+)? to map to original image\.\]$/.test(text)) return ''
  let match
  while ((match = INTERNAL_NOTICE.exec(text))) text = text.slice(match[0].length)
  return text
}

export function engineInstruction(item: ChatItem) {
  if (item.kind !== 'user_text' || !item.fromEngine || item.compactSummary || item.fromSubagent) return
  const { text } = item
  if (isAbortedTurn(text) || isInterruptMarker(text)) return
  if (/^You are Codex\b/.test(text)) return 'chat.modelInstructions'
  if (/^This terminal belongs to project\b/.test(text)) return 'chat.projectInstructions'
  if (/^<(?:developer_instructions|persistent_mode)>/.test(text)) return 'chat.turnInstructions'
  if (/^<model_switch>/.test(text)) return 'chat.modelSwitch'
  if (/^<skills_instructions>/.test(text)) return 'chat.engineSkills'
  if (/^<(?:multi_agent_role|multi_agent_mode|collaboration_mode|collaboration_instructions)>/.test(text)) return 'chat.agentInstructions'
  if (/^<(?:environment_context|environment_instructions|permissions|recommended_plugins|model_instructions|tools)(?:\s|>)/.test(text)) return 'chat.engineContext'
  if (item.instruction) return 'chat.agentInstructions'
}

export const isAbortedTurn = (text: string) =>
  /^\s*<turn_aborted>[^<>]*<\/turn_aborted>\s*$/.test(text)

// Só chamado para mensagens cuja autoria já foi identificada pela engine.
// Não altera o texto guardado no histórico e preserva exemplos dentro de código.
const ENVELOPES = /<\/?(?:developer_instructions|persistent_mode|model_switch|model_instructions|tools|skills_instructions|multi_agent_role|multi_agent_mode|recommended_plugins|environment_context|permissions|collaboration_mode|collaboration_instructions|environment_instructions|filesystem|workspace_roots)(?:\s[^>]*)?>/g

export function formatEngineMessage(text: string): string {
  let fence: { char: string; length: number } | undefined
  return text.split('\n').map((line) => {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/)
    if (marker) {
      if (!fence) fence = { char: marker[1][0], length: marker[1].length }
      else if (marker[1][0] === fence.char && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined
      return line
    }
    if (fence) return line
    // As tags de dados do ambiente ficam legíveis, sem perder valores ou paths.
    return line.replace(ENVELOPES, '\n')
      .replace(/<(permission_profile|file_system) type="([^"]+)"\s*\/?>/g, '\n$1: $2\n')
      .replace(/<\/permission_profile>/g, '\n')
      .replace(/><(?=[a-z_]+>)/g, '>\n<')
      .replace(/<([a-z_]+)>([^<>]+)<\/\1>/g, (_all, name, value) => `${name}: ${value}`)
  }).join('\n').trim()
}

/** Fecha a cerca na prévia para que as reticências não fiquem dentro do código. */
export function collapseMarkdown(lines: string[], limit: number): string {
  const preview = lines.slice(0, limit)
  let fence: string | undefined
  let fenceStart = -1
  for (const [i, line] of preview.entries()) {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/)
    if (!marker) continue
    if (!fence) { fence = marker[1]; fenceStart = i }
    else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined
  }
  // A captura multi_agent_role corta justamente na abertura da cerca. Não
  // desenhar um bloco de código vazio nessa prévia.
  if (fence && preview.slice(fenceStart + 1).every((line) => !line.trim())) {
    preview.splice(fenceStart)
    fence = undefined
  }
  return preview.join('\n') + (fence ? `\n${fence}` : '') + '\n\n…'
}
