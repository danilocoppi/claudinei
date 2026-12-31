import type { ModelCatalog } from './engine-options.js'

export type Count = { kind: 'measured' | 'estimated'; value: number } | { kind: 'unknown'; value: null }
export const unknownCount: Count = Object.freeze({ kind: 'unknown', value: null })
const valid = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
export const measured = (value: number): Count => valid(value) ? { kind: 'measured', value } : unknownCount
export const estimated = (value: number): Count => valid(value) ? { kind: 'estimated', value } : unknownCount

export interface BudgetInput {
  /** Catálogo C1 do destino já selecionado. C2 confere a identidade e a vigência no envio. */
  catalog?: ModelCatalog
  model: string
  effort?: string
  session: { kind: 'recreate'; occupied?: Count } | { kind: 'continue'; occupied: Count; includesRequest?: boolean }
  /** Custos adicionais, excluindo o que já consta na ocupação. */
  instructions: Count
  tools: Count
  attachments: Count
  reserve: Count
  request: { text: string; tokens?: Count }
  /** Limites da mensagem nova (histórico formatado + pedido). Ausência = sem teto adicional.
   * Se houver teto sem valor confirmado, passar unknownCount. Política limita só o histórico. */
  cli?: { tokens?: Count; bytes?: Count; chars?: Count }
  policyTokens?: Count
  /** Tokens, quando fornecidos, devem medir o pacote completo, incluindo
   * cabeçalho, resumo, blocos e a separação do pedido, sem o pedido. */
  history?: { header?: string; summary?: string; blocks: readonly string[]; separator?: string; tokens?: Count }
  requestSeparator?: string
}

export type BudgetLimit = 'window' | 'policy' | 'cliTokens' | 'cliChars' | 'cliBytes' |
  'historyChars' | 'historyBytes' | 'summaryChars'
export interface LimitCheck {
  id: BudgetLimit
  unit: 'tokens' | 'chars' | 'bytes'
  capacity: Count
  required: Count
  available: Count
  remaining: Count
  blocked: boolean
  exceeded: boolean
}
export interface ContextBudget {
  window: Count
  request: Count
  history: { tokens: Count; chars: Count; bytes: Count; summaryChars: Count }
  /** Tokens para o pacote inteiro, antes e depois da proposta. Os tetos
   * físicos permanecem independentes, mesmo com a janela desconhecida. */
  available: Count
  remaining: Count
  limiting: BudgetLimit
  limits: LimitCheck[]
  status: 'fits' | 'review' | 'cut' | 'blocked'
}

function clean(n: Count): Count {
  return valid(n?.value) && (n.kind === 'measured' || n.kind === 'estimated') ? n : unknownCount
}

function calculate(counts: Count[], fn: (values: number[]) => number): Count {
  const values: number[] = []
  let approximate = false
  for (const n of counts) {
    const c = clean(n)
    if (c.value === null) return unknownCount
    values.push(c.value)
    approximate ||= c.kind === 'estimated'
  }
  const value = fn(values)
  return approximate ? estimated(value) : measured(value)
}

const sum = (counts: Count[]) => calculate(counts, ns => ns.reduce((a, b) => a + b, 0))
const space = (cap: Count, used: Count) => calculate([cap, used], ([a, b]) => Math.max(0, a - b))

function windowFor({ catalog, model, effort }: BudgetInput): Count {
  if (!catalog?.catalogConfirmed || (!model && catalog.configuredIssue)) return unknownCount
  const id = model || catalog.defaultModel
  if (!id || !catalog.models.includes(id)) return unknownCount
  const options = catalog.modelOptions?.[id]
  if (!options || (effort && effort !== 'auto' && !options.efforts.includes(effort))) return unknownCount
  const window = options.contextWindow
  if (!window || window.tokens <= 0) return unknownCount
  return window.kind === 'known' ? measured(window.tokens) : estimated(window.tokens)
}

// Aproximação explícita quando há texto, sem presumir um tokenizador específico.
// ASCII em grupos de três, demais unidades UTF-16 individualmente. Não garante encaixe.
function textTokens(text: string, supplied?: Count) {
  if (supplied !== undefined) return clean(supplied)
  if (!text.length) return measured(0)
  let ascii = 0
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) < 128) ascii++
  return estimated(text.length - ascii + Math.ceil(ascii / 3))
}

/** C5b pode medir exatamente esta string e passá-la como history.tokens.
 * O resumo é o conteúdo editável, separado do cabeçalho e das tags fixas. */
export function formatBudgetHistory({ history, request, requestSeparator }: BudgetInput) {
  if (!history) return ''
  const pieces = [history.header, history.summary, ...history.blocks].filter(Boolean)
  if (!pieces.length) return ''
  return pieces.join(history.separator ?? '\n\n') + (request.text ? requestSeparator ?? '\n\n' : '')
}

const utf8 = new TextEncoder()
const bytes = (s: string) => measured(utf8.encode(s).length)

export function contextBudget(input: BudgetInput): ContextBudget {
  const window = windowFor(input)
  const { session, cli, policyTokens } = input
  const request = textTokens(input.request.text, input.request.tokens)
  const text = formatBudgetHistory(input)
  const history = {
    tokens: textTokens(text, input.history?.tokens), chars: measured(text.length), bytes: bytes(text),
    summaryChars: measured(input.history?.summary?.length ?? 0),
  }
  const mandatory = [input.instructions, input.tools, input.attachments, input.reserve]
  if (session.kind === 'recreate') mandatory.push(request)
  else if (!session.includesRequest) mandatory.push(session.occupied, request)
  else if (request.value !== null && valid(session.occupied?.value) && session.occupied.value >= request.value)
    mandatory.push(session.occupied)
  else {
    // Contagem ausente ou inconsistente. Uma das duas parcelas ainda pode
    // provar o excesso por si só, mas somá-las contaria o pedido duas vezes.
    mandatory.push(unknownCount, request.value === null ? session.occupied : request)
  }

  const limits: LimitCheck[] = []
  function check(id: BudgetLimit, unit: LimitCheck['unit'], cap: Count, fixed: Count[], proposed: Count) {
    const capacity = clean(cap)
    const required = sum(fixed)
    const available = space(capacity, required)
    // Mesmo com lacunas, uma parcela conhecida pode sozinha exceder o teto.
    // A prova do excesso não transforma o saldo desconhecido em zero.
    let lower = 0
    for (const count of fixed) {
      const part = clean(count)
      if (part.value !== null) lower += part.value
    }
    const blocked = capacity.value !== null && lower > capacity.value
    const exceeded = blocked || (capacity.value !== null && proposed.value !== null && lower + proposed.value > capacity.value)
    limits.push({ id, unit, capacity, required, available, remaining: space(available, proposed), blocked, exceeded })
  }
  check('window', 'tokens', window, mandatory, history.tokens)
  if (policyTokens !== undefined) check('policy', 'tokens', policyTokens, [], history.tokens)
  if (cli?.tokens !== undefined) check('cliTokens', 'tokens', cli.tokens, [request], history.tokens)
  if (cli?.chars !== undefined) check('cliChars', 'chars', cli.chars, [measured(input.request.text.length)], history.chars)
  if (cli?.bytes !== undefined) check('cliBytes', 'bytes', cli.bytes, [bytes(input.request.text)], history.bytes)
  check('historyChars', 'chars', measured(64000), [], history.chars)
  check('historyBytes', 'bytes', measured(100 * 1024), [], history.bytes)
  check('summaryChars', 'chars', measured(12000), [], history.summaryChars)

  const tokenLimits = limits.filter(l => l.unit === 'tokens')
  const available = calculate(tokenLimits.map(l => l.available), ns => Math.min(...ns))
  const remaining = space(available, history.tokens)
  const blocked = limits.find(l => l.blocked)
  const excess = limits.find(l => l.exceeded)
  const uncertain = limits.find(l => l.remaining.value === null)
  const limiting = blocked ?? excess ?? uncertain ?? limits.find(l => l.remaining.value === 0) ??
    tokenLimits.find(l => l.available.value === available.value)!
  return {
    window, request, history, available, remaining, limits, limiting: limiting.id,
    status: blocked ? 'blocked' : excess ? 'cut' : uncertain ? 'review' : 'fits',
  }
}
