/** Origem resolvida pelo servidor. A geração muda se o prefixo deixar de ser estável. */
export type HistorySource = {
  localId: string
  engineSessionId: string
  generation: string
} & (
  | { engine: 'claude' | 'codex' | 'kimi' | 'acp'; unit: 'byte' }
  | { engine: 'opencode'; unit: 'index' }
)

export interface EventPosition {
  pos: number
  /** Ordem a partir de zero entre eventos do mesmo pos, antes da redução para a tela. */
  eventIndex: number
}

type TargetField =
  | { field: 'text' | 'thinking'; toolUseId?: never }
  | { field: 'tool_input' | 'tool_output'; toolUseId: string }

/** Índice no content original, inclusive blocos ocultos. String equivale ao bloco zero. */
type TargetBlock = TargetField & { blockIndex: number }

export type StoredTarget = HistorySource & EventPosition & TargetBlock & { kind: 'stored' }

function checkIndex(n: number): void {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('invalid_history_index')
}

/**
 * Usar a sequência do parser, crescente e com os grupos completos. Recortar a
 * página entre posições é seguro. Ordenar os hits ou ocultar eventos antes de
 * contar mudaria a identidade ao recarregar em outra janela.
 */
export function eventPositions(events: readonly { pos: number }[]): EventPosition[] {
  let last = -1
  let eventIndex = 0
  return events.map(({ pos }) => {
    checkIndex(pos)
    if (pos < last) throw new RangeError('unordered_history')
    eventIndex = pos === last ? eventIndex + 1 : 0
    last = pos
    return { pos, eventIndex }
  })
}

/** Constrói a referência a partir de dados tipados. A rota ainda deve validar a entrada externa. */
export function historyTarget(source: HistorySource, { pos, eventIndex }: EventPosition, block: TargetBlock): StoredTarget {
  if (!source.localId || !source.engineSessionId || source.engineSessionId === '(preview)' || !source.generation
    || source.unit !== (source.engine === 'opencode' ? 'index' : 'byte')) throw new Error('invalid_history_source')
  checkIndex(pos)
  checkIndex(eventIndex)
  checkIndex(block.blockIndex)
  // Não propagar texto, raw ou outros campos de uma ocorrência para a referência.
  const { localId, engineSessionId, generation } = source
  const origin: HistorySource = source.unit === 'index'
    ? { localId, engineSessionId, generation, engine: source.engine, unit: 'index' }
    : { localId, engineSessionId, generation, engine: source.engine, unit: 'byte' }
  const base = { ...origin, kind: 'stored' as const, pos, eventIndex, blockIndex: block.blockIndex }
  if (block.field === 'tool_input' || block.field === 'tool_output') {
    if (!block.toolUseId) throw new Error('missing_tool_use_id')
    return { ...base, field: block.field, toolUseId: block.toolUseId }
  }
  return { ...base, field: block.field }
}
