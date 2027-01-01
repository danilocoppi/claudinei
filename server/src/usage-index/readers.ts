import { usageSources, type UsageOrigin, type UsageEngine } from '../../../shared/usage-tokens.js'
import { contextFlags, modeFlags, gap, incompleteInput } from './quality.js'
import type { UsageRow } from './store.js'

/**
 * Leitores de uma linha dos históricos JSONL do Claude e do Codex.
 * Cada leitor faz um filtro barato por texto antes do `JSON.parse` e devolve só
 * números, modelo, pasta e hora — o texto das mensagens nunca sai daqui.
 */

export interface ClaudeHit {
  key: string
  row: UsageRow
  /** Gravação de cache dividida pela validade (`usage.cache_creation`); sem divisão, validade desconhecida. */
  write5m: number
  write1h: number
  writeUnknown: number
}

export interface CodexParser {
  /** Linha de uso de um `token_count` que conta; null para o resto. */
  feed(line: string): UsageRow | null
  /** Estado serializado, guardado em `FileState.parser` junto do offset. */
  state(): string
}

const UNKNOWN_MODEL = 'desconhecido'

/** 'YYYY-MM-DDTHH' em UTC; null quando o horário não é legível. */
export function hourOf(timestamp: string): string | null {
  if (typeof timestamp !== 'string' || !timestamp) return null
  const ms = Date.parse(timestamp)
  if (!Number.isFinite(ms)) return null
  return new Date(ms).toISOString().slice(0, 13)
}

// Todo número de uma linha de uso precisa ser inteiro finito e não negativo:
// um NaN viraria NULL no SQLite e derrubaria a fatia inteira.
function count(v: unknown): number {
  return valid(v) ? v : 0
}

const valid = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

function counters(engine: keyof typeof usageSources, input: unknown, read: unknown, write: unknown, output: unknown, reasoning: unknown) {
  const source = usageSources[engine]
  let flags = (valid(input) ? 0 : gap.input) | (valid(read) ? 0 : gap.cacheRead) |
    (valid(write) ? 0 : gap.cacheWrite) | (valid(output) ? 0 : gap.output)
  let fresh = count(input), cacheRead = count(read), cacheWrite = count(write)
  if (source.inputIncludesRead || source.inputIncludesWrite) {
    const included = (source.inputIncludesRead ? cacheRead : 0) + (source.inputIncludesWrite ? cacheWrite : 0)
    // Não repartir uma entrada impossível. Manter as demais categorias válidas.
    if (included > fresh) {
      flags |= incompleteInput
      fresh = cacheRead = cacheWrite = 0
    } else if (flags & incompleteInput) {
      flags |= gap.input
      fresh = 0
    } else fresh -= included
  }
  if (!valid(reasoning) || !valid(output) || reasoning > output) flags |= gap.reasoning
  if (!(flags & incompleteInput)) {
    flags |= contextFlags(fresh + cacheRead + cacheWrite)
  }
  return { flags, input: fresh, cacheRead, cacheWrite, output: count(output),
    reasoning: flags & gap.reasoning ? 0 : count(reasoning) }
}

function originOf(o: Record<string, unknown>): UsageOrigin {
  const origin = o.origin
  if (origin === 'auxiliary' || origin === 'task' || origin === 'main' || origin === 'sub') return origin
  if (o.isSidechain === true || (typeof o.agentId === 'string' && o.agentId)) return 'sub'
  return o.isSidechain === false ? 'main' : 'unknown'
}

function parse(line: string): any {
  try { return JSON.parse(line) } catch { return null }
}

const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** null para linha que não interessa, malformada, de erro de API ou `<synthetic>`. */
export function readClaudeLine(line: string): ClaudeHit | null {
  if (!line.includes('"type":"assistant"')) return null
  const o = parse(line)
  if (!isObject(o) || o.type !== 'assistant' || o.isApiErrorMessage) return null
  const msg = o.message
  if (!isObject(msg) || typeof msg.id !== 'string' || !msg.id || !isObject(msg.usage)) return null
  if (msg.model === '<synthetic>') return null
  const hour = hourOf(o.timestamp)
  if (!hour) return null
  const u = msg.usage
  const key = typeof o.requestId === 'string' && o.requestId ? `${msg.id}:${o.requestId}` : msg.id
  const total = count(u.cache_creation_input_tokens)
  const split = isObject(u.cache_creation) ? u.cache_creation : null
  let w1h = count(split?.ephemeral_1h_input_tokens)
  let w5m = count(split?.ephemeral_5m_input_tokens)
  if (w1h + w5m > total) w1h = w5m = 0
  const usage = counters('claude', u.input_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens, u.output_tokens,
    u.output_tokens_details?.thinking_tokens)
  usage.flags |= modeFlags(u.speed ?? msg.speed ?? o.speed, u.inference_geo ?? msg.inference_geo ?? o.inference_geo)
  return {
    key,
    write5m: w5m,
    writeUnknown: total - w1h - w5m,
    write1h: w1h,
    row: {
      hour,
      engine: 'claude',
      native:typeof o.sessionId==='string'?o.sessionId:undefined, anchor:msg.id,
      model: typeof msg.model === 'string' && msg.model ? msg.model : UNKNOWN_MODEL,
      cwd: typeof o.cwd === 'string' ? o.cwd : '',
      origin: originOf(o),
      ...usage,
    },
  }
}

interface CodexState {
  copiedParent?:boolean
  tier?:string
  forkAt?:number
  anchor?:string
  model: string
  cwd: string
  session: string
  origin: UsageOrigin
  lastTotal: Record<string, number> | null
  lastEvent: string
}

const fields = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens', 'reasoning_output_tokens', 'total_tokens']
function totalOf(v: unknown): Record<string, number> | null {
  if (!isObject(v)) return null
  if (!valid(v.total_tokens) && !valid(v.input_tokens) && !valid(v.output_tokens)) return null
  const entries = fields.filter(k => valid(v[k])).map(k => [k, v[k]])
  return entries.length ? Object.fromEntries(entries) : null
}

function restore(saved: string | null | undefined): CodexState {
  const o = saved ? parse(saved) : null
  return {
    copiedParent:o?.copiedParent===true,
    tier:typeof o?.tier==='string'?o.tier:undefined,
    forkAt:typeof o?.forkAt==='number'?o.forkAt:undefined,
    model: typeof o?.model === 'string' && o.model ? o.model : UNKNOWN_MODEL,
    cwd: typeof o?.cwd === 'string' ? o.cwd : '',
    anchor:typeof o?.anchor==='string'?o.anchor:undefined,
    session: typeof o?.session === 'string' ? o.session : '',
    origin: isObject(o) ? originOf(o) : 'unknown',
    lastTotal: totalOf(o?.lastTotal),
    lastEvent: typeof o?.lastEvent === 'string' ? o.lastEvent : '',
  }
}

function sessionOrigin(p: Record<string, unknown>): UsageOrigin {
  const source = p.source
  if (isObject(source)) {
    if (source.internal || source.subagent === 'compact' || source.subagent === 'review') return 'auxiliary'
    if (source.subagent || source.sub_agent) return 'sub'
  }
  // cli, exec e cwd não demonstram a finalidade da chamada.
  return originOf(p)
}

export function createCodexParser(saved?: string | null, fileIdentity?: string): CodexParser {
  let st = restore(saved)
  return {
    feed(line: string): UsageRow | null {
      if (!line.includes('"turn_context"') && !line.includes('"token_count"') && !line.includes('"thread_settings_applied"') && !line.includes('"session_meta"')) return null
      const o = parse(line)
      if (!isObject(o) || !isObject(o.payload)) return null
      const p = o.payload
      // 0.179 grava inclusive a session_meta do pai, com a hora do fork.
      // A aplicação das configurações do filho fecha a cópia. No formato
      // anterior, sem esse marco, recorrer ao intervalo da rajada (T3).
      const at=Date.parse(o.timestamp)
      if(st.forkAt!==undefined){
        if(o.type==='session_meta' && p.id!==st.session && p.cli_version)st.copiedParent=true
        if((p.type==='thread_settings_applied' && p.thread_id===st.session) ||
           (!st.copiedParent && at-st.forkAt>=1000)){
          st.forkAt=undefined
          st.copiedParent=false
        }else{
          if(p.type==='token_count') {
            st.lastTotal=totalOf(p.info?.total_token_usage)
            if(Number.isFinite(at))st.forkAt=at
          }
          return null
        }
      }
      if (o.type === 'session_meta') {
        const fork=p.forked_from_id??p.source?.subagent?.thread_spawn?.parent_thread_id
        const id = typeof p.id === 'string' ? p.id : ''
        if (id !== st.session) st = restore(null)
        if(typeof fork==='string' && Number.isFinite(at))st.forkAt=at
        st.session = id
        st.anchor = undefined
        st.origin = sessionOrigin(p)
        if (typeof p.cwd === 'string') st.cwd = p.cwd
        return null
      }
      if(p.type==='thread_settings_applied' && p.thread_id===st.session && isObject(p.thread_settings)){
        st.tier=p.thread_settings.service_tier
        if(typeof p.thread_settings.model==='string')st.model=p.thread_settings.model
      }
      if (o.type === 'turn_context') {
        if ('service_tier' in p) st.tier=p.service_tier
        st.anchor=typeof p.turn_id==='string' && p.turn_id.length<=200?p.turn_id:undefined
        if (typeof p.model === 'string' && p.model) st.model = p.model
        if (typeof p.cwd === 'string') st.cwd = p.cwd
        return null
      }
      if (o.type !== 'event_msg' || p.type !== 'token_count') return null
      const info = p.info
      if (!isObject(info) || !isObject(info.last_token_usage)) return null
      const hour = hourOf(o.timestamp)
      if (!hour) return null
      const last = info.last_token_usage
      const total = totalOf(info.total_token_usage)
      const prev = st.lastTotal
      const response = typeof info.response_id === 'string' ? info.response_id : ''
      // Sem total, só consideramos cópia o evento idêntico, inclusive no instante.
      const event = JSON.stringify([o.timestamp, response, fields.map(k => valid(last[k]) ? last[k] : null)])
      if (total && prev) {
        if (total.total_tokens !== undefined && prev.total_tokens !== undefined
          ? total.total_tokens === prev.total_tokens : JSON.stringify(total) === JSON.stringify(prev)) return null
      } else if (event === st.lastEvent) return null

      // Queda = nova sequência. Conta só o último pedido, nunca o saldo acumulado.
      const reset = total && prev && Object.keys(total).some(k => total[k] < prev[k])
      st.lastTotal = total
      st.lastEvent = event
      // O protocolo Codex desserializa cache_write_input_tokens ausente como zero.
      const counts = counters('codex', last.input_tokens, last.cached_input_tokens,
        last.cache_write_input_tokens === undefined ? 0 : last.cache_write_input_tokens,
        last.output_tokens, last.reasoning_output_tokens)
      counts.flags |= modeFlags(info.service_tier ?? p.service_tier ?? st.tier, 'global')
      if (!total || reset) counts.flags |= gap.estimated
      const explicit = originOf(p)
      const origin = explicit === 'unknown' ? st.origin : explicit
      // Sem resposta nem sessão, só há evidência de repetição no mesmo arquivo.
      const scope = st.session ? 'session:' + st.session : fileIdentity && 'file:' + fileIdentity
      const key = response ? 'response:' + response : scope && JSON.stringify([scope, total, event])
      return {
        native:st.session, anchor:typeof p.turn_id==='string'?p.turn_id:st.anchor,
        hour, engine: 'codex', model: st.model, cwd: st.cwd, origin,
        eventKey: key ? 'codex:' + key : undefined, ...counts,
      }
    },
    state: () => JSON.stringify(st),
  }
}

/** Um uso de plugin lido do histórico: só o nome do plugin, a origem, a pasta e a hora. */
export interface PluginUse {
  /** Chave de deduplicação: `tool:<id do tool_use>` ou `cmd:<uuid da linha>:<plugin>`. */
  key: string
  day: string // UTC, 'YYYY-MM-DD'
  at: string // ISO
  cwd: string
  /** Sessão do Claude (`sessionId`); os subagentes levam a da sessão-mãe. */
  session: string
  plugin: string // nome do plugin, sem @marketplace
  origin: 'user' | 'model'
}

const PLUGIN_NAME = /^[A-Za-z0-9][\w.-]*$/
const MCP_PLUGIN = /^mcp__plugin_(.+?)_[^_]+__/
const COMMAND_NAME = /<command-name>\/([^<\s]+)<\/command-name>/g

/** `plugin:coisa` → `plugin`; sem `:` (skill ou agente embutido) → null. */
function pluginOf(qualified: unknown): string | null {
  if (typeof qualified !== 'string') return null
  const i = qualified.indexOf(':')
  if (i <= 0) return null
  const name = qualified.slice(0, i)
  return PLUGIN_NAME.test(name) ? name : null
}

/**
 * Usos de plugin numa linha do histórico do Claude: skills (`Skill`), agentes (`Agent`/`Task`
 * com `subagent_type` `plugin:agente`) e ferramentas MCP de plugin (`mcp__plugin_<plugin>_…`),
 * chamados pelo modelo; e comandos `/<plugin>:<comando>` digitados pela pessoa.
 */
export function readClaudePluginUses(line: string): PluginUse[] {
  const isAssistant = line.includes('"type":"assistant"')
  if (!isAssistant && !line.includes('<command-name>')) return []
  const o = parse(line)
  if (!isObject(o)) return []
  const at = typeof o.timestamp === 'string' && Number.isFinite(Date.parse(o.timestamp)) ? new Date(Date.parse(o.timestamp)).toISOString() : null
  if (!at) return []
  const base = { day: at.slice(0, 10), at, cwd: typeof o.cwd === 'string' ? o.cwd : '', session: typeof o.sessionId === 'string' ? o.sessionId : '' }
  const out: PluginUse[] = []
  const content = isObject(o.message) ? o.message.content : undefined
  if (o.type === 'assistant' && Array.isArray(content)) {
    for (const b of content) {
      if (!isObject(b) || b.type !== 'tool_use' || typeof b.id !== 'string' || !b.id) continue
      const input = isObject(b.input) ? b.input : {}
      let plugin: string | null = null
      if (b.name === 'Skill') plugin = pluginOf(input.skill)
      else if (b.name === 'Agent' || b.name === 'Task') plugin = pluginOf(input.subagent_type)
      else if (typeof b.name === 'string') plugin = MCP_PLUGIN.exec(b.name)?.[1] ?? null
      if (plugin) out.push({ key: `tool:${b.id}`, ...base, plugin, origin: 'model' })
    }
  } else if (o.type === 'user' && typeof o.uuid === 'string') {
    const text = typeof content === 'string' ? content
      : Array.isArray(content) ? content.map((b) => (isObject(b) && typeof b.text === 'string' ? b.text : '')).join('\n') : ''
    for (const m of text.matchAll(COMMAND_NAME)) {
      const plugin = pluginOf(m[1])
      if (plugin) out.push({ key: `cmd:${o.uuid}:${plugin}`, ...base, plugin, origin: 'user' })
    }
  }
  return out
}
