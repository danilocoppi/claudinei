export const remoteHours = [1, 4, 8, 12, 24, 48, 72, 168, 336, 720] as const
export const remoteCaps = [0, 32000, 64000, 128000, 256000] as const
export interface RemoteControls {
  ready: boolean
  canCompact: boolean
  turn?: number
  context?: {
    tokens?: number; window?: number; auto: number | null; cap?: number
    full: boolean; compacting: boolean; result?: 'done' | 'failed' | 'interrupted'
  }
  model: string
  effort: string
  models: { id: string; name: string }[]
  efforts: string[]
  question?: { toolUseId: string; questions: {
    header: string; question: string; multiSelect: boolean; options: { label: string; description: string }[]
  }[] }
  permission?: { requestId: string; tool: string; input: string; expiresAt: number }
}
export const audioBlockBytes = 45 * 1024
export const remoteAudioSeconds = 180
export type RemoteLine = { role: 'user' | 'assistant'; text: string; dictated?: true }
export interface RemoteTarget {
  localId: string
  name: string
  engine: string
  status: string
  blocked: boolean
}
export interface RemoteState {
  controls?: RemoteControls
  expires: number
  targets: RemoteTarget[]
  selected: string
  revision: number
  speech?: boolean
  lines?: RemoteLine[]
}
export interface RemoteAdmin {
  decisions?: boolean
  setup?: "local" | "unavailable" | "localhost"
  tunnelAvailable?: boolean
  tunnelActive?: boolean
  origin?: string
  expires?: number
  paired?: boolean
  targets: RemoteTarget[]
  invite?: string
}

export interface VpsProfile {
  host: string
  port: number
  origin: string
  hostKey: string
}
export interface VpsSetup {
  external?: boolean
  profile?: VpsProfile
  publicKey?: string
}

export type TunnelIssue = 'sshFailed' | 'httpsFailed' | 'dnsFailed' | 'tlsFailed' | 'proxyFailed'
