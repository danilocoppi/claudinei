import type { Db } from './db.js'

/**
 * Marcas do operador: trechos da conversa que ele marcou como pendência
 * (`open`) ou feito (`done`), e itens do "Esperando você" do agente marcados
 * como feitos (`origin: 'agent_waiting'`). São do terminal (projeto + motor) e
 * somem com o projeto (ON DELETE CASCADE). A tela acha o trecho de novo pelo
 * `quote` com o contexto `prefix`/`suffix`, na mensagem de posição `pos` da
 * conversa `engineSessionId`.
 */
export type MarkOrigin = 'message' | 'agent_waiting'
export type MarkState = 'open' | 'done'
export const MARK_ORIGINS: readonly MarkOrigin[] = ['message', 'agent_waiting']
export const MARK_STATES: readonly MarkState[] = ['open', 'done']

export interface OperatorMark {
  id: number; projectId: number; engine: string
  engineSessionId: string | null; pos: number | null
  quote: string; prefix: string; suffix: string
  origin: MarkOrigin; state: MarkState
  /** Já foi pendência aberta: o Reabrir a devolve a `open` em vez de apagá-la. */
  everOpen: boolean
  createdAt: string; doneAt: string | null
}

export type NewOperatorMark = Omit<OperatorMark, 'id' | 'createdAt' | 'doneAt' | 'everOpen'>

interface MarkRow {
  id: number; project_id: number; engine: string; engine_session_id: string | null; pos: number | null
  quote: string; prefix: string; suffix: string; origin: MarkOrigin; state: MarkState
  ever_open: number; created_at: string; done_at: string | null
}

const toMark = (r: MarkRow): OperatorMark => ({
  id: r.id, projectId: r.project_id, engine: r.engine,
  engineSessionId: r.engine_session_id, pos: r.pos,
  quote: r.quote, prefix: r.prefix, suffix: r.suffix,
  origin: r.origin, state: r.state, everOpen: r.ever_open === 1,
  createdAt: r.created_at, doneAt: r.done_at,
})

export type MarksService = ReturnType<typeof createMarksService>

export function createMarksService(db: Db) {
  const listStmt = db.prepare('SELECT * FROM operator_marks WHERE project_id=? AND engine=? ORDER BY id')
  const doneWaiting = db.prepare("SELECT quote FROM operator_marks WHERE project_id=? AND engine=? AND origin='agent_waiting' AND state='done'").pluck()
  const getStmt = db.prepare('SELECT * FROM operator_marks WHERE id=?')
  const insertStmt = db.prepare(`INSERT INTO operator_marks
    (project_id, engine, engine_session_id, pos, quote, prefix, suffix, origin, state, ever_open, created_at, done_at)
    VALUES (@projectId, @engine, @engineSessionId, @pos, @quote, @prefix, @suffix, @origin, @state, @everOpen, @now, @doneAt)`)
  // Abrir marca a torna "já foi pendência" de vez; o feito guarda quando.
  const setStateStmt = db.prepare(`UPDATE operator_marks SET state=@state,
    done_at = CASE WHEN @state = 'done' THEN @now ELSE NULL END,
    ever_open = CASE WHEN @state = 'open' THEN 1 ELSE ever_open END
    WHERE id=@id`)
  const setPosStmt = db.prepare('UPDATE operator_marks SET pos=? WHERE id=? AND pos IS NULL')
  const deleteStmt = db.prepare('DELETE FROM operator_marks WHERE id=?')
  const clearDoneStmt = db.prepare("DELETE FROM operator_marks WHERE project_id=? AND engine=? AND state='done'")
  const clearDoneOfStmt = db.prepare("DELETE FROM operator_marks WHERE project_id=? AND engine=? AND state='done' AND origin=?")
  // O feito de um item do agente vale enquanto o item está na lista dele: fora dela, é esquecido.
  const forgetWaitingStmt = db.prepare(`DELETE FROM operator_marks WHERE project_id=? AND engine=? AND origin='agent_waiting'
    AND quote NOT IN (SELECT value FROM json_each(?))`)

  const get = (id: number): OperatorMark | null => {
    const row = getStmt.get(id) as MarkRow | undefined
    return row ? toMark(row) : null
  }
  /** Lê de volta uma marca que acabou de ser gravada (existe por construção). */
  const fetch = (id: number): OperatorMark => {
    const mark = get(id)
    if (!mark) throw new Error(`marca ${id} não existe`)
    return mark
  }
  const setState = (id: number, state: MarkState): OperatorMark => {
    setStateStmt.run({ id, state, now: new Date().toISOString() })
    return fetch(id)
  }

  return {
    get,
    doneWaiting: (projectId: number, engine: string) => doneWaiting.all(projectId, engine) as string[],
    list: (projectId: number, engine: string): OperatorMark[] =>
      (listStmt.all(projectId, engine) as MarkRow[]).map(toMark),
    create(input: NewOperatorMark): OperatorMark {
      const now = new Date().toISOString()
      const info = insertStmt.run({
        projectId: input.projectId, engine: input.engine,
        engineSessionId: input.engineSessionId, pos: input.pos,
        quote: input.quote, prefix: input.prefix, suffix: input.suffix,
        origin: input.origin, state: input.state,
        everOpen: input.state === 'open' ? 1 : 0, now,
        doneAt: input.state === 'done' ? now : null,
      })
      return fetch(Number(info.lastInsertRowid))
    },
    setState,
    /** Marca que já foi pendência volta a `open`; a que nasceu feita é apagada (devolve null). */
    reopen(id: number): OperatorMark | null {
      const mark = fetch(id)
      if (mark.everOpen) return setState(id, 'open')
      deleteStmt.run(id)
      return null
    },
    /** Âncora tardia: grava a posição só uma vez (quando ainda é nula). */
    setPos: (id: number, pos: number): boolean => setPosStmt.run(pos, id).changes > 0,
    remove(id: number): void { deleteStmt.run(id) },
    /** Apaga as feitas do terminal; com `origin`, só as dessa origem. Devolve quantas saíram. */
    clearDone: (projectId: number, engine: string, origin?: MarkOrigin): number =>
      (origin ? clearDoneOfStmt.run(projectId, engine, origin) : clearDoneStmt.run(projectId, engine)).changes,
    /**
     * Esquece as marcas dos itens do agente (`agent_waiting`) do terminal cujo
     * texto não está em `keep` (sem `keep`, todas): o item que saiu do
     * "Esperando você" e volta depois aparece aberto. As do operador
     * (`message`) nunca são tocadas. Devolve quantas saíram.
     */
    forgetAgentWaiting: (projectId: number, engine: string, keep: readonly string[] = []): number =>
      forgetWaitingStmt.run(projectId, engine, JSON.stringify(keep)).changes,
  }
}
