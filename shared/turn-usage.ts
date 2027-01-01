export interface TurnUsage {
  tokens: number
  input: number
  output: number
  cache?: number
  costUsd?: number
  costUnknown?:boolean
  legacyCumulativeUsd?:number
  model?: string
  effort?: string
}
