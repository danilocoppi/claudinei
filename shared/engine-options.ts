export type PermissionMode = 'default' | 'auto' | 'acceptEdits' | 'plan' | 'bypassPermissions'
export const DEFAULT_PERMISSION_MODE: PermissionMode = 'bypassPermissions'

export interface CatalogDiagnostics {
  source: 'live' | 'cache' | 'fallback' | 'unavailable'
  /** Epoch em ms. A contingência embutida não tem data de leitura. */
  readAt: number | null
  validUntil: number | null
  ageMs: number | null
}

export interface ModelOptions {
  contextWindow?: { tokens: number; kind: 'known' | 'estimated' }
  /** Nome publicado pela engine; o id continua sendo enviado à CLI. */
  displayName?: string
  efforts: string[]
  defaultEffort: string
}

export function modelDisplayName(catalog: ModelCatalog | undefined, model: string): string {
  return catalog?.modelOptions?.[model]?.displayName || model
}

export interface ModelCatalog {
  /** Uma lista completa ao vivo confirma presença e ausência na consulta atual, mesmo sem ID de conta. */
  catalogConfirmed?: boolean
  configuredIssue?: { model: string; reason: 'not_listed' | 'unconfirmed' }
  models: string[]
  efforts: string[]
  modelOptions?: Record<string, ModelOptions>
  /** Modelo usado quando a sessão deixa a escolha para a configuração da CLI. */
  defaultModel?: string
}

export function effortsForModel(catalog: ModelCatalog | undefined, model?: string | null): string[] {
  const options = catalog?.modelOptions?.[model || catalog.defaultModel || '']
  return options ? ['auto', ...options.efforts] : catalog?.efforts ?? []
}

/** Proposta apenas. Trocar o esforço exige aceite explícito do operador. */
export function suggestedEffort(catalog: ModelCatalog | undefined, model: string, current: string) {
  if (!catalog || !current || current === 'auto') return
  const options = effortsForModel(catalog, model)
  if (!options.length || options.includes(current)) return
  const preferred = catalog.modelOptions?.[model || catalog.defaultModel || '']?.defaultEffort
  return preferred && options.includes(preferred) ? preferred : options[0]
}

export interface AcpOptions {
  commands:string[]
  efforts:string[]
  modes:string[]
  version:string
  image:boolean
  resume?:boolean
  steer:boolean
  extra:{id:string;name:string;value:string;options:{value:string;name:string}[]}[]
}

/** Informações estáticas. O suporte a steer em ACP só se descobre na sessão. */
export interface ChatCapabilities {
  interactive?: boolean
  rest: boolean
  steerReceipt: boolean
}
