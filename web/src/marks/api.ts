import { tabQuery } from '../tabScope'
import { req } from '../api'
import type { MarkOrigin, MarkState, OperatorMark } from '../types'

/**
 * Marcas do operador no servidor (server/src/routes/operator-marks.ts). Toda
 * mudança também chega às telas pelo WebSocket (`operator_marks`, com a lista
 * inteira do terminal): quem chama não precisa aplicar a resposta no store.
 */
const marksUrl = (projectId: number) => `/api/projects/${projectId}/marks`

export interface NewMarkBody {
  waitingRevision?:string
  engine: string
  engineSessionId: string | null
  pos: number | null
  quote: string
  prefix: string
  suffix: string
  origin: MarkOrigin
  state: MarkState
  decision?: 'denied' | 'conditional' | 'skipped'
}

export type MarkPatch = { state: MarkState } | { reopen: true } | { pos: number }

export const fetchMarks = (projectId: number, engine: string): Promise<OperatorMark[]> =>
  req<{ marks: OperatorMark[] }>(`${marksUrl(projectId)}?engine=${encodeURIComponent(engine)}${tabQuery(projectId, engine, "&")}`).then((r) => r.marks)

export const createMark = (projectId: number, body: NewMarkBody): Promise<OperatorMark> =>
  req<OperatorMark>(marksUrl(projectId) + tabQuery(projectId, body.engine), { method: 'POST', body: JSON.stringify(body) })

/** Devolve a marca como ficou; null quando o Reabrir apagou a que nasceu feita. */
export const patchMark = (projectId: number, id: number, body: MarkPatch): Promise<OperatorMark | null> =>
  req<{ mark: OperatorMark | null }>(`${marksUrl(projectId)}/${id}${tabQuery(projectId)}`, { method: 'PATCH', body: JSON.stringify(body) })
    .then((r) => r.mark)

export const deleteMark = (projectId: number, id: number): Promise<void> =>
  req<void>(`${marksUrl(projectId)}/${id}${tabQuery(projectId)}`, { method: 'DELETE' })

/** Apaga as feitas do terminal; com `origin`, só as dessa origem. Devolve quantas saíram. */
export const clearDoneMarks = (projectId: number, engine: string, origin?: MarkOrigin): Promise<number> =>
  req<{ removed: number }>(
    `${marksUrl(projectId)}?engine=${encodeURIComponent(engine)}${tabQuery(projectId, engine, "&")}&state=done${origin ? `&origin=${origin}` : ''}`,
    { method: 'DELETE' },
  ).then((r) => r.removed)
