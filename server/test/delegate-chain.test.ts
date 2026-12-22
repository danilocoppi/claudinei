import { describe, it, expect } from 'vitest'
import { openDb } from '../src/db.js'
import { createTasksService } from '../src/tasks.js'
import { TASK_INTERRUPTED_TEXT } from '../src/claude/manager.js'
import { decideDispatch, decideAsk, countsAsFailure, ancestorWalkStart, INTERRUPTED_TEXT, CANCELLED_TEXT, CHAIN_MAX_DEPTH, CHAIN_MAX_TASKS, ASK_MAX_DEPTH } from '../src/delegate/chain.js'

const NOW = Date.parse('2026-11-29T12:00:00Z')
const iso = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const failed = (minAgo: number, result: string | null = 'boom') => ({ status: 'failed', result, updatedAt: iso(minAgo) })

function base(over: Partial<Parameters<typeof decideDispatch>[0]> = {}): Parameters<typeof decideDispatch>[0] {
  return { from: { kind: 'root' }, targetProjectId: 2, targetName: 'B', openAncestorOrigins: [], tasksInRoot: 0, recent: [], now: NOW, ...over }
}

const child = (id: number, rootTaskId: number, depth: number) => ({ kind: 'child' as const, mother: { id, rootTaskId, depth } })

describe('decideDispatch', () => {
  it('irmã de tarefa raiz (sem mãe): parentTaskId nulo, mesmo depth', () => {
    expect(decideDispatch(base({ from: { kind: 'sibling', woken: { id: 5, parentTaskId: null, rootTaskId: 5, depth: 0 } } }))).toEqual({ ok: true, chain: { parentTaskId: null, rootTaskId: 5, depth: 0 } })
  })
  it('ancestorWalkStart: filha = a mãe; irmã = a mãe da tarefa do aviso; raiz = nada', () => {
    expect(ancestorWalkStart(child(9, 7, 0))).toBe(9)
    expect(ancestorWalkStart({ kind: 'sibling', woken: { id: 12, parentTaskId: 9, rootTaskId: 7, depth: 1 } })).toBe(9)
    expect(ancestorWalkStart({ kind: 'sibling', woken: { id: 5, parentTaskId: null, rootTaskId: 5, depth: 0 } })).toBeNull()
    expect(ancestorWalkStart({ kind: 'root' })).toBeNull()
  })
  it('o texto de interrupção da política é o do manager (guarda contra deriva)', () => {
    expect(INTERRUPTED_TEXT).toBe(TASK_INTERRUPTED_TEXT)
  })
  it('cadeia nova: ok, depth 0', () => expect(decideDispatch(base({ from: { kind: 'root' } }))).toEqual({ ok: true, chain: { parentTaskId: null, rootTaskId: null, depth: 0 } }))
  it('filha: depth+1 e a mãe é a própria tarefa mother', () => {
    expect(decideDispatch(base({ from: child(9, 7, 0) }))).toEqual({ ok: true, chain: { parentTaskId: 9, rootTaskId: 7, depth: 1 } })
  })
  it('irmã: mesmo depth e mesma mãe', () => {
    expect(decideDispatch(base({ from: { kind: 'sibling', woken: { id: 12, parentTaskId: 9, rootTaskId: 7, depth: 1 } } }))).toEqual({ ok: true, chain: { parentTaskId: 9, rootTaskId: 7, depth: 1 } })
  })
  it('ancestral em aberto recusa com o texto do design', () => {
    expect(decideDispatch(base({ from: child(9, 9, 0), openAncestorOrigins: [2] }))).toEqual({
      ok: false, reason: 'ancestor',
      message: 'Refused: B is still working on a task above you in this chain. Finish your part; your result reaches whoever asked you automatically.',
    })
  })
  it('profundidade 5 recusa; 4 passa', () => {
    const at = (d: number) => decideDispatch(base({ from: child(9, 9, d) }))
    expect(at(CHAIN_MAX_DEPTH - 1).ok).toBe(true)
    expect(at(CHAIN_MAX_DEPTH)).toMatchObject({ ok: false, reason: 'depth', message: 'Refused: this chain of tasks is already 4 levels deep. Do the work yourself or report back what is missing.' })
  })
  it('teto: 20 tarefas na raiz recusa; 19 passa', () => {
    const p = child(9, 9, 0)
    expect(decideDispatch(base({ from: p, tasksInRoot: CHAIN_MAX_TASKS - 1 })).ok).toBe(true)
    expect(decideDispatch(base({ from: p, tasksInRoot: CHAIN_MAX_TASKS }))).toMatchObject({
      ok: false, reason: 'cap', message: 'Refused: this chain of tasks already created 20 tasks. Stop delegating and report back to whoever asked.',
    })
  })
  it('corte: 3 falhas que contam em < 30 min recusa', () => {
    expect(decideDispatch(base({ recent: [failed(1), failed(2), failed(3)] }))).toEqual({
      ok: false, reason: 'breaker',
      message: 'Refused: the last 3 tasks sent from here to B failed in the last 30 minutes. Do not retry; tell the operator what happened.',
    })
  })
  it('corte: duas falhas não bastam', () => {
    expect(decideDispatch(base({ recent: [failed(1), failed(2)] })).ok).toBe(true)
  })
  it('corte: falha por interrupção, limite, reinício ou busy não conta', () => {
    for (const t of ['interrupted by the operator', 'limite de uso do Claude', 'limite de uso do Claude — a janela reabre às 14:05', 'interrompida pelo reinício do Claudinei', 'target agent is busy', 'target agent is busy; try again shortly']) {
      expect(countsAsFailure(t), t).toBe(false)
      expect(decideDispatch(base({ recent: [failed(1, t), failed(2), failed(3)] })).ok, t).toBe(true)
    }
    expect(countsAsFailure('boom')).toBe(true)
    expect(countsAsFailure(null)).toBe(true)
  })
  it('corte: pedido cancelado pelo operador não conta', () => {
    expect(CANCELLED_TEXT).toBe('cancelled by the operator')
    expect(countsAsFailure('cancelled by the operator')).toBe(false)
    expect(decideDispatch(base({ recent: [failed(1, 'cancelled by the operator'), failed(2), failed(3)] })).ok).toBe(true)
  })
  it('corte: as que não contam são puladas e as 3 seguintes decidem', () => {
    expect(decideDispatch(base({ recent: [failed(1, 'target agent is busy'), failed(2), failed(3), failed(4)] })).ok).toBe(false)
  })
  it('corte: uma completed mais nova zera', () => {
    expect(decideDispatch(base({ recent: [{ status: 'completed', result: 'ok', updatedAt: iso(1) }, failed(2), failed(3), failed(4)] })).ok).toBe(true)
  })
  it('corte: a mais nova falha há 31 min solta', () => {
    expect(decideDispatch(base({ recent: [failed(31), failed(32), failed(33)] })).ok).toBe(true)
  })
  it('a ordem: ancestral antes de profundidade e teto', () => {
    const r = decideDispatch(base({ from: child(9, 9, 9), openAncestorOrigins: [2], tasksInRoot: 99 }))
    expect(r).toMatchObject({ ok: false, reason: 'ancestor' })
  })
})

describe('decideAsk', () => {
  it('a primeira pergunta tem nível 1; quem responde ao nível N pergunta no N+1, até 4', () => {
    expect(ASK_MAX_DEPTH).toBe(4)
    expect(decideAsk(undefined)).toEqual({ ok: true, level: 1 })
    expect(decideAsk(3)).toEqual({ ok: true, level: 4 })
    expect(decideAsk(4)).toEqual({
      ok: false, reason: 'depth',
      message: 'Refused: this chain of questions is already 4 levels deep. Answer with what you know or use dispatch_task.',
    })
  })
})

describe('tasks: cadeia', () => {
  function setup() {
    const db = openDb(':memory:')
    const p = db.prepare(`INSERT INTO projects (name, path, color, icon) VALUES (?, ?, ?, ?)`)
    for (const n of ['A', 'B', 'C']) p.run(n, `/tmp/${n}`, '#fff', 'x')
    return { db, tasks: createTasksService(db) }
  }
  it('sem chain a tarefa é raiz de si mesma', () => {
    const { tasks } = setup()
    const { id } = tasks.create(1, 2, 'x')
    expect(tasks.get(id)).toMatchObject({ parentTaskId: null, rootTaskId: id, depth: 0 })
  })
  it('com chain grava os campos; countInRoot conta a raiz e as filhas', () => {
    const { tasks } = setup()
    const r = tasks.create(1, 2, 'raiz')
    const c = tasks.create(2, 3, 'filha', 'queued', null, { parentTaskId: r.id, rootTaskId: r.id, depth: 1 })
    expect(tasks.get(c.id)).toMatchObject({ parentTaskId: r.id, rootTaskId: r.id, depth: 1 })
    expect(tasks.countInRoot(r.id)).toBe(2)
  })
  it('openAncestorOrigins sobe pela cadeia e devolve só as in_progress', () => {
    const { db, tasks } = setup()
    const r = tasks.create(1, 2, 'raiz', 'in_progress') // origem A(1)
    const c = tasks.create(2, 3, 'filha', 'in_progress', null, { parentTaskId: r.id, rootTaskId: r.id, depth: 1 }) // origem B(2)
    const g = tasks.create(3, 1, 'neta', 'queued', null, { parentTaskId: c.id, rootTaskId: r.id, depth: 2 })
    expect(tasks.openAncestorOrigins(g.id).sort()).toEqual([1, 2])
    expect(tasks.openAncestorOrigins(c.id).sort()).toEqual([1, 2])
    db.prepare(`UPDATE tasks SET status='completed' WHERE id=?`).run(r.id)
    expect(tasks.openAncestorOrigins(c.id)).toEqual([2])
  })
  it('recentOutcomes: mesmo remetente/engine e alvo, da mais nova para a mais antiga', () => {
    const { db, tasks } = setup()
    const a = tasks.create(1, 2, 'a', 'queued', 'claude')
    const b = tasks.create(1, 2, 'b', 'queued', 'claude')
    tasks.create(1, 3, 'outro alvo', 'queued', 'claude')
    tasks.create(1, 2, 'outra engine', 'queued', 'codex')
    db.prepare(`UPDATE tasks SET status='failed', result='x', updated_at='2026-11-29 10:00:00' WHERE id=?`).run(a.id)
    db.prepare(`UPDATE tasks SET status='failed', result='y', updated_at='2026-11-29 11:00:00' WHERE id=?`).run(b.id)
    const out = tasks.recentOutcomes(1, 'claude', 2, 5)
    expect(out.filter((o) => o.status === 'failed').map((o) => o.result)).toEqual(['y', 'x'])
    expect(out).toHaveLength(2)
  })
})
