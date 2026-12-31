import { contextBudget, formatBudgetHistory, type BudgetInput, type ContextBudget } from '../../../shared/context-budget.js'
import { detectPasteCredentials } from '../../../shared/pasteCredentials.js'
import type { AgentEvent } from '../engine/types.js'
import type { HistoryPage, HistoryPageOptions } from '../history-page.js'
import { deSubagente, dropOpenTurn, HANDOFF_PREFIX, isCompactionSummary, messagesOf, reviewedBlock, textoDoOperador } from './handoff.js'

// O adaptador deve cumprir maxBytes. Não recorrer a readHistory (leitura integral).
export const selectionBounds = Object.freeze({ events: 1024, pages: 16, bytes: 2 * 1024 * 1024, fragments: 2048 })
export interface HistorySource {
  read?: (options: HistoryPageOptions) => Promise<HistoryPage>
  before?: number
  working?: boolean
  constraints?: readonly string[]
  transferHeader?: string
  reference?: { text: string; authorized: boolean }
}

type Omission = 'unavailable' | 'pages' | 'events' | 'bytes' | 'fragments' | 'automatic' | 'private' | 'attachment' |
  'credentials' | 'duplicate' | 'tool' | 'inProgress' | 'budget' | 'reference' | 'summary'
type Omissions = Partial<Record<Omission, number>>
type OmitPart = (reason: Omission, count?: number) => void
type Budget = Omit<BudgetInput, 'history'>
type Source = 'operator' | 'agent' | 'summary' | 'tool'
type Fragment = { order: number; source: Source; text: string; priority: number }
export interface Selection {
  status: 'blocked' | 'review' | 'ready'
  reason?: 'request' | 'constraints' | 'credentials'
  text: string
  summary?: string
  gap: boolean
  omissions: Omissions
  scanned: { events: number; pages: number; bytes: number }
  budget: ContextBudget
  selected: Fragment[]
}

/** Lê de trás para frente. Mesmo páginas vazias consomem uma chamada.
 * Bytes da carga serializada e teto solicitado ao adaptador são independentes. */
async function collect(source: HistorySource, scanned: Selection['scanned'], omit: OmitPart) {
  const pages: AgentEvent[][] = []
  let before = source.before
  let gap = true
  const { events, bytes, pages: maxPages } = selectionBounds
  let middleGap = false
  let forceHead = false
  const chunk = bytes / maxPages
  if (!source.read) omit('unavailable')
  else while (scanned.pages < maxPages) {
    // Reserve a última chamada e espaço para o objetivo. "before" é um
    // deslocamento em bytes. O leitor descarta a última linha incompleta.
    const head = before != null && (forceHead || scanned.pages === maxPages-1 ||
      scanned.events === events-1 || scanned.bytes >= bytes-chunk)
    const maxBytes = Math.min(bytes - scanned.bytes, chunk)
    const end = head ? Math.min(before!,maxBytes) : before
    const skipped = end !== before
    const minItems = Math.min(128, events - scanned.events)
    if (!maxBytes || !minItems) { omit(maxBytes ? 'events' : 'bytes'); break }
    scanned.pages++
    let page: HistoryPage
    try { page = await source.read({ before:end, minItems, maxBytes, firstChunkBytes:maxBytes }) }
    catch { omit('unavailable'); break }
    if (!Number.isSafeInteger(page.start) || page.start < 0 || (end != null && page.start >= end)) {
      omit('unavailable')
      break
    }
    const group: AgentEvent[] = []
    pages.push(group)
    const reserve = !head && !page.atStart
    let cut = false
    for (let i = 0; i < page.events.length; i++) {
      const e = page.events[head ? i : page.events.length-1-i]
      if (scanned.events >= events-Number(reserve)) { omit('events',page.events.length-i); cut = true; break }
      let size: number
      try { size = Buffer.byteLength(JSON.stringify(e)) }
      catch { omit('unavailable'); cut = true; break }
      if (size + scanned.bytes > bytes-(reserve ? chunk : 0)) { omit('bytes',page.events.length-i); cut = true; break }
      scanned.bytes += size
      scanned.events++
      group.push(e)
    }
    if (head) group.reverse()
    if (scanned.pages === maxPages && (skipped || !page.atStart)) omit('pages')
    else if (skipped && !forceHead) omit(scanned.events === events ? 'events' : 'bytes')
    if (page.atStart) {
      gap = forceHead || skipped || cut
      middleGap = gap && head && group.length > 0
      break
    }
    if (head) { omit('unavailable'); break }
    if (cut) forceHead = true
    before = page.start
  }
  const all = pages.flat().reverse()
  const firstTurn = all.find(e => e.kind === 'user' && (isCompactionSummary(e) || textoDoOperador(e)))
  if (!gap && (!all.length || (firstTurn && isCompactionSummary(firstTurn)))) {
    omit('unavailable')
    gap = true
  }
  const complete = source.working ? dropOpenTurn(all) : all
  if (complete.length < all.length) omit('inProgress',all.length-complete.length)
  return { events:complete, gap, middleGap }
}

const constraint = /\b(?:não|nunca|sem|proibido|obrigatório|restriç(?:ão|ões)|must|never|do not|don't|without|constraints?|no|sin|prohibido|restricciones)\b|禁止|请勿|不要|しないで/iu
const decision = /\b(?:decis[aã]o|decidimos|decidido|decisión|acordamos|decision|decided|agreed|chosen)\b|決定|决定/iu
const verification = /\b(?:test(?:s|es?)?|passed|failed|build|lint|vitest|verificad[oa]|aprovad[oa]|pruebas?|fallaron|error|erro)\b|テスト|検証|测试/iu
const file = /[\w.-]\/[\w.-]|[\w-]\.[a-z0-9]{1,8}\b/i
const rawAttachment = /data:[^,\s]{0,120};base64,|(?:^|\s)[a-zA-Z0-9+/]{512,}={0,2}(?:\s|$)/

function unsafe(text: string) {
  if (rawAttachment.test(text)) return 'attachment'
  try {
    const result = detectPasteCredentials(text)
    if (!result.partial && !result.ranges.length) return
  } catch { /* Não exportar material que não foi possível examinar. */ }
  return 'credentials'
}

// Apenas texto visível. De ferramentas, só caminho/campo de comando relevante
// ou verificação curta. Nunca serializar entrada, resultado bruto ou thinking no pacote.
function extract(events: AgentEvent[], omit: OmitPart) {
  const pieces = new Map<string,Fragment>()
  // Só um fragmento de operador pode substituir uma saída após o teto.
  // Guardar as chaves descartáveis evita varrer o mapa para cada linha longa.
  const disposable = new Set<string>()
  let firstHuman = true
  let lastHuman: Fragment[] = []
  let order = 0
  function add(source: Source, text: string, reviewed=false) {
    if (!text.trim()) return
    const risk = unsafe(text)
    if (risk) {
      omit(risk)
      // Um segredo pode abranger várias linhas. Retirar todas as linhas
      // atingidas e verificar novamente o conjunto, inclusive nas junções.
      if (source !== 'operator' || risk !== 'credentials') return
      try {
        const { ranges, partial } = detectPasteCredentials(text)
        if (partial || !ranges.length) return
        let start = 0
        text = text.split('\n').filter(line => {
          const end = start + line.length
          const keep = !ranges.some(r => r.start <= end && r.end > start)
          start = end + 1
          return keep
        }).join('\n')
        if (unsafe(text)) return
      } catch { return }
    }
    // Um resumo revisado é um documento. Separá-lo em linhas perderia
    // repetições e a indentação, além de permitir cortes silenciosos.
    if(reviewed){
      const key='summary:'+text
      if(pieces.has(key)){omit('duplicate');return}
      if(pieces.size>=selectionBounds.fragments){omit('fragments');return}
      pieces.set(key,{order:order++,source,text,priority:0})
      return
    }
    const human: Fragment[] = []
    const lines = text.split(/\r?\n/)
    for (const raw of lines) {
      const line = raw.trim()
      if (!line) continue
      const priority = source === 'operator' && constraint.test(line) ? 1 :
        decision.test(line) ? 2 : file.test(line) ? 4 : verification.test(line) ? 5 : 6
      const key = line.normalize('NFC')
      const prev = pieces.get(key)
      const part = { order:order++, source, text:line, priority }
      if (source === 'operator' && firstHuman) part.priority = Math.min(1,priority)
      if (prev) {
        omit('duplicate')
        if (prev.priority <= part.priority) {
          if (source === 'operator') human.push(prev)
          continue
        }
      } else if (pieces.size >= selectionBounds.fragments) {
        omit('fragments')
        if (source !== 'operator') continue
        // Preservar instruções recentes mesmo após muita saída de ferramentas.
        const discard = disposable.values().next().value
        if (discard === undefined) continue
        pieces.delete(discard)
        disposable.delete(discard)
      }
      pieces.set(key,part)
      if (part.priority > 1) disposable.add(key)
      else disposable.delete(key)
      if (source === 'operator') human.push(part)
    }
    if (human.length) { firstHuman = false; lastHuman = human }
  }
  for (const evt of events) {
    if ((evt.kind !== 'user' && evt.kind !== 'assistant') || deSubagente(evt)) { omit('automatic'); continue }
    const content = evt.message?.content
    const blocks = Array.isArray(content) ? content : []
    const compact = isCompactionSummary(evt)
    const human = textoDoOperador(evt)
    if (compact || human.startsWith(HANDOFF_PREFIX)) {
      // Também há resumos enviados pela primeira versão de C6, sem a tag de bloco.
      if (human.startsWith(HANDOFF_PREFIX+': Reviewed summary.\n\n')) {
        add('summary',human.slice(human.indexOf('\n\n')+2),true)
        continue
      }
      // Desembrulha pacotes anteriores sem copiar a referência do cabeçalho.
      for (const item of messagesOf([evt])) {
        if (item.text.startsWith(HANDOFF_PREFIX)) omit('automatic')
        else add(item.role,item.text,!compact && item.role==='summary')
      }
      continue
    }
    if (evt.kind === 'user' && human) add('operator',human)
    else if (evt.kind === 'assistant' && typeof content === 'string') add('agent',content)
    else if (!blocks.length) omit('automatic')
    for (const block of blocks) {
      if (block.type === 'text') {
        if (evt.kind === 'assistant' && block.text) add('agent',block.text)
        else if (!human) omit('automatic')
      } else if (block.type === 'tool_use') {
        const input = block.input as Record<string,unknown> | undefined
        const path = input?.file_path ?? input?.path
        const command = input?.command
        if (typeof path === 'string' && path.length <= 512) add('tool',path)
        else if (typeof command === 'string' && command.length <= 300 && verification.test(command)) add('tool',command)
        else omit('tool')
      } else if (block.type === 'tool_result') {
        const result = block.content
        const values = Array.isArray(result) ? result.map(b=>b?.type === 'text' ? b.text : null) : [result]
        for (const value of values) {
          if (typeof value === 'string' && value.length <= 300 && verification.test(value)) add('tool',value)
          else omit('tool')
        }
      } else if (/thinking|reasoning/.test(block.type)) omit('private')
      else omit('attachment')
    }
  }
  for (const part of lastHuman) part.priority = Math.min(part.priority,3)
  return [...pieces.values()]
}

const byTime = (a:Fragment,b:Fragment) => a.order-b.order
const block = (p:Fragment) => p.source==='summary' && p.priority===0 ? reviewedBlock(p.text) : '=== ' + (p.source === 'summary' ? 'earlier summary' : p.source === 'tool' ? 'agent' : p.source) +
  ' ===\n' + (p.source === 'tool' ? '→ ' : '') + p.text

/** Sem envio ou mutação da sessão. C6 precisa de nova conferência após editar o resumo. */
export async function selectHistory(input: Budget, source: HistorySource): Promise<Selection> {
  const omissions: Omissions = {}
  const omit: OmitPart = (reason,n=1) => { omissions[reason] = (omissions[reason] ?? 0) + n }
  const scanned = { events:0, pages:0, bytes:0 }
  let gap = false
  const initial = contextBudget({ ...input, history:undefined })
  const stop = (reason: NonNullable<Selection['reason']>, budget = initial): Selection =>
    ({ status:'blocked', reason, budget, text:'', selected:[], gap, scanned, omissions })
  if (initial.status === 'blocked') return stop('request')
  const requestRisk = unsafe(input.request.text)
  if (requestRisk) { omit(requestRisk); return stop('credentials') }
  const required = (source.constraints ?? []).filter(text => {
    const risk = unsafe(text)
    if (risk) omit(risk)
    return !risk
  })
  const read = await collect(source, scanned, omit)
  gap = read.gap
  const pieces = extract(read.events,omit)
  const explicit = required.filter(s=>s.trim()).map((text,i): Fragment =>
    ({ source:'operator', priority:0, text, order:i-required.length }))
  const unique = new Map<string,Fragment>()
  for (const part of [...explicit,...pieces]) {
    const key = part.text.normalize('NFC')
    const prev = unique.get(key)
    if (prev) {
      omit('duplicate')
      if (prev.priority <= part.priority) continue
    }
    unique.set(key,part)
  }
  const sorted = [...unique.values()].sort((a,b)=>a.priority-b.priority || b.order-a.order)
  const editable = !source.transferHeader && (initial.status === 'review' || initial.window.kind !== 'measured')
  const ref = source.reference
  let header = (source.transferHeader ?? HANDOFF_PREFIX + ': Selected history, oldest first.') + (read.middleGap ? ' Gap in history.' : gap ? ' Beginning unavailable.' : '')
  const prepare = (parts:Fragment[]): BudgetInput => {
    const blocks = [...parts].sort(byTime).map(block)
    return { ...input, requestSeparator:input.requestSeparator ?? '\n\n=== request ===\n',
      history: { header, ...(editable ? { summary:blocks.join('\n\n'), blocks:[] } : { blocks }) } }
  }
  let selected = sorted.filter(p=>p.priority===0)
  const optional = sorted.filter(p=>p.priority>0)
  const mandatory = contextBudget(prepare(selected))
  if (mandatory.status === 'cut' || mandatory.status === 'blocked') {
    if (selected.length) return stop('constraints',mandatory)
    omit('budget',optional.length)
    return { status:'review', budget:initial, text:input.request.text, selected, gap, scanned, omissions }
  }
  let accepted = mandatory
  // Testar lotes preserva a prioridade sem medir o pacote inteiro para cada
  // linha quando todas cabem. Se não couber, dividir e tentar as mais importantes.
  function choose(batch: Fragment[]) {
    if (!batch.length) return
    const first = block(batch[0])
    const limits = accepted.limits.filter(l => l.id !== 'summaryChars' || editable)
    // O separador só aumenta a carga. Uma unidade ASCII ocupa ao menos
    // 1/3 de token na estimativa de C5a, com arredondamento do bloco inteiro.
    const fits = (text:string) => {
      const minimum = { chars:text.length, bytes:Buffer.byteLength(text), tokens:Math.floor(text.length/3) }
      return limits.every(l => l.remaining.value == null || minimum[l.unit] <= l.remaining.value)
    }
    if (!fits(first)) {
      const candidates = batch.filter(p=>fits(block(p)))
      omit('budget',batch.length-candidates.length)
      choose(candidates)
      return
    }
    const next = selected.concat(batch)
    const candidate = prepare(next)
    const short = editable && candidate.history!.summary!.length > 4000
    const budget = short ? undefined : contextBudget(candidate)
    if (budget && budget.status !== 'cut' && budget.status !== 'blocked') {
      selected = next
      accepted = budget
      return
    }
    if (batch.length === 1) { omit(short ? 'summary' : 'budget'); return }
    const mid = Math.floor(batch.length/2)
    choose(batch.slice(0,mid))
    choose(batch.slice(mid))
  }
  choose(optional)
  selected.sort(byTime)
  if (ref) {
    const plain = header
    if (ref.authorized && ref.text.length <= 512 && !/[\r\n]/.test(ref.text) && !unsafe(ref.text)) {
      header += ' Source: ' + ref.text
      if (contextBudget(prepare(selected)).status === 'cut') header = plain
    }
    if (plain === header) omit('reference')
  }
  const output = prepare(selected)
  const budget = contextBudget(output)
  const text = formatBudgetHistory(output) + input.request.text
  const risk = unsafe(text)
  if (risk) { omit(risk); return stop('credentials',budget) }
  return { status:editable || gap ? 'review' : 'ready', text, summary:output.history?.summary,
    selected, gap, scanned, omissions, budget }
}
