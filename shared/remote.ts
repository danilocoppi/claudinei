export const remoteHours = [1, 4, 8, 12, 24, 48, 72, 168, 336, 720] as const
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
  expires: number
  targets: RemoteTarget[]
  selected: string
  revision: number
  speech?: boolean
  lines?: RemoteLine[]
}
export interface RemoteAdmin {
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
