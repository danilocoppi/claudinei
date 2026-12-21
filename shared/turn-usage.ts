export interface TurnUsage {
  tokens: number
  input: number
  output: number
  cache?: number
  costUsd?: number
  model?: string
  effort?: string
}
