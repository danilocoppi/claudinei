import { describe, it, expect, beforeEach } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, type Db } from '../src/db.js'
import { createProjectsService } from '../src/projects.js'
import { createMarksService } from '../src/operator-marks.js'

/**
 * Marcas do operador: trechos da conversa marcados como pendência ou feito,
 * por terminal (projeto + motor).
 */
let db: Db
let marks: ReturnType<typeof createMarksService>
let projectId: number

beforeEach(() => {
  db = openDb(':memory:')
  marks = createMarksService(db)
  projectId = createProjectsService(db).create({ name: 'Padaria', path: mkdtempSync(join(tmpdir(), 'marcas-')) }).id
})

const nova = (over: Partial<Parameters<typeof marks.create>[0]> = {}) => marks.create({
  projectId, engine: 'claude', engineSessionId: 'sess-1', pos: 3,
  quote: 'trocar o forno', prefix: 'antes ', suffix: ' depois',
  origin: 'message', state: 'open', ...over,
})

describe('serviço das marcas do operador', () => {
  it('cria e lista por terminal; outro motor não aparece', () => {
    const a = nova()
    nova({ engine: 'codex', quote: 'do codex' })
    expect(a).toEqual({
      id: expect.any(Number), projectId, engine: 'claude', engineSessionId: 'sess-1', pos: 3,
      quote: 'trocar o forno', prefix: 'antes ', suffix: ' depois',
      origin: 'message', state: 'open', everOpen: true,
      createdAt: expect.any(String), doneAt: null,
    })
    expect(marks.list(projectId, 'claude')).toEqual([a])
    expect(marks.list(projectId, 'codex').map((m) => m.quote)).toEqual(['do codex'])
  })

  it('marca nascida feita: doneAt preenchido e everOpen falso; sessão e pos podem ser nulos', () => {
    const m = nova({ state: 'done', origin: 'agent_waiting', engineSessionId: null, pos: null })
    expect(m).toMatchObject({ state: 'done', everOpen: false, engineSessionId: null, pos: null, origin: 'agent_waiting' })
    expect(m.doneAt).toEqual(expect.any(String))
  })

  it('a recusa sai das decisões em aberto e é esquecida quando o item sai do progresso', () => {
    const m = nova({ state: 'done', origin: 'agent_waiting', decision: 'denied' as const })
    expect(marks.doneWaiting(projectId, 'claude')).toEqual([m.quote])
    expect(marks.forgetAgentWaiting(projectId, 'claude', [m.quote])).toBe(0)
    expect(marks.get(m.id)?.decision).toBe('denied')
    expect(marks.forgetAgentWaiting(projectId, 'claude')).toBe(1)
    expect(marks.doneWaiting(projectId, 'claude')).toEqual([])
  })

  it("setState('done') preenche doneAt; voltar a open limpa", () => {
    const m = nova()
    const feita = marks.setState(m.id, 'done')
    expect(feita.state).toBe('done')
    expect(feita.doneAt).toEqual(expect.any(String))
    const aberta = marks.setState(m.id, 'open')
    expect(aberta).toMatchObject({ state: 'open', doneAt: null, everOpen: true })
  })

  it('reopen de marca que já foi pendência: volta a open', () => {
    const m = nova()
    marks.setState(m.id, 'done')
    expect(marks.reopen(m.id)).toMatchObject({ id: m.id, state: 'open', doneAt: null, everOpen: true })
  })

  it('reopen de marca que nasceu feita: apaga e devolve null', () => {
    const m = nova({ state: 'done' })
    expect(marks.reopen(m.id)).toBeNull()
    expect(marks.list(projectId, 'claude')).toEqual([])
  })

  it('setPos grava uma vez e ignora a segunda', () => {
    const m = nova({ pos: null })
    expect(marks.setPos(m.id, 7)).toBe(true)
    expect(marks.setPos(m.id, 9)).toBe(false)
    expect(marks.get(m.id)?.pos).toBe(7)
  })

  it('clearDone só apaga os feitos do terminal', () => {
    const aberta = nova({ quote: 'aberta' })
    nova({ quote: 'feita 1', state: 'done' })
    nova({ quote: 'feita 2', state: 'done' })
    const deOutroMotor = nova({ quote: 'feita do codex', engine: 'codex', state: 'done' })
    expect(marks.clearDone(projectId, 'claude')).toBe(2)
    expect(marks.list(projectId, 'claude')).toEqual([aberta])
    expect(marks.list(projectId, 'codex')).toEqual([deOutroMotor])
  })

  it('clearDone com origem só apaga os feitos dessa origem', () => {
    const aberta = nova({ quote: 'aberta' })
    nova({ quote: 'feita minha', state: 'done' })
    const doAgente = nova({ quote: 'item do agente', origin: 'agent_waiting', state: 'done', engineSessionId: null, pos: null })
    expect(marks.clearDone(projectId, 'claude', 'message')).toBe(1)
    expect(marks.list(projectId, 'claude')).toEqual([aberta, doAgente])
  })

  it('forgetAgentWaiting apaga só os feitos do agente fora da lista; as do operador ficam', () => {
    const minha = nova({ quote: 'item que fica', state: 'done' })
    const segue = nova({ quote: 'item que fica', origin: 'agent_waiting', state: 'done', engineSessionId: null, pos: null })
    nova({ quote: 'item que saiu', origin: 'agent_waiting', state: 'done', engineSessionId: null, pos: null })
    const deOutroMotor = nova({ quote: 'item que saiu', origin: 'agent_waiting', state: 'done', engine: 'codex', engineSessionId: null, pos: null })
    expect(marks.forgetAgentWaiting(projectId, 'claude', ['item que fica', 'outro'])).toBe(1)
    expect(marks.list(projectId, 'claude')).toEqual([minha, segue])
    expect(marks.list(projectId, 'codex')).toEqual([deOutroMotor])
  })

  it('forgetAgentWaiting sem lista apaga todos os feitos do agente do terminal', () => {
    const minha = nova({ quote: 'pendência minha' })
    nova({ quote: 'a', origin: 'agent_waiting', state: 'done', engineSessionId: null, pos: null })
    nova({ quote: 'b', origin: 'agent_waiting', state: 'done', engineSessionId: null, pos: null })
    expect(marks.forgetAgentWaiting(projectId, 'claude')).toBe(2)
    expect(marks.list(projectId, 'claude')).toEqual([minha])
    expect(marks.forgetAgentWaiting(projectId, 'claude')).toBe(0)
  })

  it('remove apaga a marca', () => {
    const m = nova()
    marks.remove(m.id)
    expect(marks.get(m.id)).toBeNull()
  })

  it('somem com o projeto', () => {
    nova()
    createProjectsService(db).remove(projectId)
    expect(db.prepare('SELECT COUNT(*) AS n FROM operator_marks').get()).toEqual({ n: 0 })
  })

  it('o banco recusa estado e origem fora dos valores', () => {
    expect(() => nova({ state: 'talvez' as never })).toThrow()
    expect(() => nova({ origin: 'outro' as never })).toThrow()
  })
})
