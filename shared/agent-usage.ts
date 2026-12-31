export interface AgentUsage {
  role: import('./usage-tokens.js').UsageOrigin
  engine: string
  model: string
  sessions: number
  spent: number
  cacheWrite: number
  cacheRead: number
}
