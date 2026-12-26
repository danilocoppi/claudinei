export const speechModes = ['economy', 'multilingual', 'hybrid', 'balanced'] as const
export interface SpeechModels {
  parakeet: boolean
  turbo: boolean
  tagarela: boolean
}
export const speechLanguages = ['auto', 'pt', 'en', 'es'] as const
export interface SpeechOptions {
  mode: typeof speechModes[number]
  language: typeof speechLanguages[number]
  phase: 'live' | 'final'
}
export interface SpeechResult {
  text: string
  engine?: keyof SpeechModels
}

// Nota curta para os motores de texto. O corpo original continua intacto.
// Não usar o selo [Claudinei: ...] reservado a mensagens automáticas.
export const DICTATION_NOTE = '[Speech-to-text] Dictation may contain errors, especially names and technical terms. Use context and clarify if ambiguity changes the task.'
const prefix = DICTATION_NOTE + '\n\n'

export function withDictation(text: string, dictated: unknown): string {
  if (dictated !== true || typeof text !== 'string' || !text.trim() || text.startsWith(prefix) ||
      /^\/[\w:.-]+(?:\s|$)/.test(text.trimStart())) return text
  return prefix + text
}

export function splitDictation(text: string): { text: string; dictated?: true } {
  return text.startsWith(prefix) ? { text: text.slice(prefix.length), dictated: true } : { text }
}
