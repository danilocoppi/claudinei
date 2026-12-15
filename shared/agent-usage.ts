export interface AgentUsage {
  role: 'main' | 'sub' | 'unknown'
  engine: string
  model: string
  sessions: number
  spent: number
  cacheWrite: number
  cacheRead: number
}
