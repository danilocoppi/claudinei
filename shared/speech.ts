export const speechModes = ['economy', 'hybrid', 'balanced'] as const
export const speechLanguages = ['auto', 'pt', 'en', 'es'] as const
export interface SpeechOptions {
  mode: typeof speechModes[number]
  language: typeof speechLanguages[number]
  phase: 'live' | 'final'
}
export interface SpeechResult {
  text: string
  engine?: 'parakeet' | 'turbo'
}
