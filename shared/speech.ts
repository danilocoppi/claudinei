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
