export type RemoteLine = { role: 'user' | 'assistant'; text: string }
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
  lines?: RemoteLine[]
}
export interface RemoteAdmin {
  setup?: "local" | "managed" | "unavailable" | "localhost"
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
  profile?: VpsProfile
  publicKey?: string
}
