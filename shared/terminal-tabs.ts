/** Identidade persistente. Só o servidor emite tabId, inclusive na migração. */
export interface TabAddress {
  readonly projectId: number
  readonly tabId: string
}

/** Uma execução. generation pertence ao vínculo da aba, não ao arquivo do histórico. */
export interface TabBinding {
  readonly localId: string
  readonly engineSessionId: string | null
  readonly generation: string
}

export type TerminalTab = TabAddress & {
  readonly engine: string
  readonly name: string
  readonly order: number
  readonly profile: { readonly model: string | null; readonly effort: string | null }
} & (
  | { readonly state: 'active' | 'raw'; readonly live: TabBinding }
  | { readonly state: 'stopped' | 'removed'; readonly live: null }
)

/** Só o legado omite tabId. Nunca confundir um vínculo parcial com a ausência dele. */
export interface TabRequest {
  readonly projectId: number
  readonly engine: string
  readonly tabId?: string
  readonly live?: TabBinding
}

export interface LiveTabRequest extends TabRequest {
  readonly live: TabBinding
}

export interface TaskAttempt {
  readonly taskId: number
  readonly attempt: number
}

export interface TabOperation {
  readonly operationId: string
}

// Objetos de protocolo fechados, sem coerção, propriedades herdadas ou getters.
type Fields = Record<string, unknown>
function record(value: unknown, required: readonly string[], optional: readonly string[] = []): value is Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  if (proto !== null && proto !== Object.prototype) return false
  return required.every(key => Object.hasOwn(value, key)) && Reflect.ownKeys(value).every(key =>
    typeof key === 'string' && (required.includes(key) || optional.includes(key))
    && Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, 'value'))
}

const positive = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0
const uuid = (id: unknown) => typeof id === 'string' && id.length === 36
  && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)
const id = (s: unknown) => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(s)
// Mesma forma de ENGINE_ID_RE em server/src/terminal-engines.ts. O registro decide disponibilidade.
const engine = (s: unknown) => typeof s === 'string' && /^[a-z0-9-]{1,32}$/.test(s)
const label = (s: unknown, max: number) => typeof s === 'string' && s.length > 0 && s.length <= max
  && s.trim() === s && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(s)

export function isTabAddress(value: unknown): value is TabAddress {
  return record(value, ['projectId', 'tabId']) && positive(value.projectId) && uuid(value.tabId)
}

export function isTabBinding(value: unknown): value is TabBinding {
  return record(value, ['localId', 'engineSessionId', 'generation'])
    && id(value.localId) && (value.engineSessionId === null || id(value.engineSessionId)) && id(value.generation)
}

export function isTabRequest(value: unknown): value is TabRequest {
  return record(value, ['projectId', 'engine'], ['tabId', 'live'])
    && positive(value.projectId) && engine(value.engine)
    && (!Object.hasOwn(value, 'tabId') || uuid(value.tabId))
    && (!Object.hasOwn(value, 'live') || isTabBinding(value.live))
}

export function isLiveTabRequest(value: unknown): value is LiveTabRequest {
  return isTabRequest(value) && Object.hasOwn(value, 'live')
}

export function isTerminalTab(value: unknown): value is TerminalTab {
  if (!record(value, ['projectId', 'tabId', 'engine', 'name', 'order', 'profile', 'state', 'live'])) return false
  const { profile, state, order } = value
  return positive(value.projectId) && uuid(value.tabId) && engine(value.engine) && label(value.name, 120)
    && typeof order === 'number' && Number.isSafeInteger(order) && order >= 0
    && record(profile, ['model', 'effort'])
    && (profile.model === null || label(profile.model, 256))
    && (profile.effort === null || label(profile.effort, 64))
    && ((state === 'active' || state === 'raw') ? isTabBinding(value.live)
      : (state === 'stopped' || state === 'removed') && value.live === null)
}

export function isTaskAttempt(value: unknown): value is TaskAttempt {
  return record(value, ['taskId', 'attempt']) && positive(value.taskId) && positive(value.attempt)
}

export function isTabOperation(value: unknown): value is TabOperation {
  return record(value, ['operationId']) && uuid(value.operationId)
}

/** Texto do operador acompanha a aba. Comandos que atuam no turno não podem atravessar uma retomada. */
export function followsTab(msg: { type?: unknown; text?: unknown }): boolean {
  if (msg.type === 'shell' || msg.type === 'mark_read') return true
  return msg.type === 'send_message' && typeof msg.text === 'string'
    && !/^\/(compact|clear|rewind|resume|undo)(?:\s|$)/i.test(msg.text.trimStart())
}

/** Diretório do seletor. Não inclui perfil, conversa nativa nem geração. */
export interface TabLabel {
  tabId: string
  engine: string
  name: string
  extra: boolean
  archived?: boolean
  hidden?: boolean
}

// Registros antigos sem aba explícita pertencem à padrão. Uma única aba
// conserva o rótulo anterior, inclusive em clientes sem diretório.
export function siblingName(tabs:TabLabel[]|undefined,engine?:string|null,id?:string|null){
  const same=tabs?.filter(t=>t.engine===engine&&!t.archived)
  if(!same||same.length<2)return ''
  return same.find(t=>id?t.tabId===id:!t.extra)?.name??''
}
export function withSibling(label:string,tabs:TabLabel[]|undefined,engine?:string|null,id?:string|null){
  const name=siblingName(tabs,engine,id)
  return name && name.toLowerCase()!==label.toLowerCase()?name+' · '+label:label
}
