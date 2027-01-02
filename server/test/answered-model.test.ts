import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { createSessionManager } from '../src/claude/manager.js'
import { modelDiffers } from '../src/claude/models.js'
import { openDb, type Db } from '../src/db.js'
import '../src/engine/index.js'
import { createProjectsService, type Project } from '../src/projects.js'

describe('modelDiffers', () => {
  it.each([
    // escolhido, o que a escolha representava, quem respondeu, diverge?
    ['opus', 'claude-opus-5-6', 'claude-opus-5-6', false],
    ['opus', 'claude-opus-5-6', 'claude-opus-4-8', true],
    ['opus', 'claude-opus-5-6', 'claude-fable-5-2', true],
    ['opus', null, 'claude-fable-5-2', true],
    ['opus', null, 'claude-opus-4-8', false],
    ['opus[1m]', 'claude-opus-5-6[1m]', 'claude-opus-5-6', false],
    ['haiku', 'claude-haiku-5-5', 'claude-haiku-5-5-20261001', false],
    ['claude-opus-4-8', null, 'claude-opus-4-8', false],
    ['claude-opus-4-8', null, 'claude-opus-5-6', true],
    [null, 'claude-opus-5-6', 'claude-opus-5-6', false],
    [null, null, 'claude-opus-5-6', false],
    ['opusplan', 'claude-opus-5-6', 'claude-sonnet-5-6', false],
    ['opus', 'claude-opus-5-6', null, false],
  ])('%s / %s / %s → %s', (chosen, expected, answered, differs) => {
    expect(modelDiffers(chosen, expected, answered)).toBe(differs)
  })
})

describe('modelo que respondeu', () => {
  let db: Db, project: Project, sent: any[], stub: any
  const fresh = () => Object.assign(new EventEmitter(), {
    status: 'idle', lastStderr: '', start() {}, send() {}, markRead() {}, interrupt: async () => {}, setModel: async () => {},
    setPermissionMode: async () => {}, setEffort: async () => {}, stop: async () => {},
  })
  const manager = () => createSessionManager({ db, sessionFactory: () => (stub = fresh()) as never, broadcast: m => sent.push(m) })
  const init = (model: string) => stub.emit('event', { kind: 'init', sessionId: 'c1', model, slashCommands: [], raw: {} })
  const answer = (model: string, raw: object = {}) => stub.emit('event',
    { kind: 'assistant', message: { role: 'assistant', model, content: [{ type: 'text', text: 'oi' }] }, raw })
  const lastStatus = () => sent.filter(m => m.type === 'session_status').at(-1)

  beforeEach(() => {
    db = openDb(':memory:')
    project = createProjectsService(db).create({ name: 'P', path: mkdtempSync(join(tmpdir(), 'am-')) })
    sent = []
  })

  it('chega à tela assim que a resposta sai, no meio do turno', () => {
    const mgr = manager()
    const { localId } = mgr.start(project, { model: 'opus' })
    expect(mgr.get(localId)).toMatchObject({ answeredModel: null, modelDiffers: false })
    init('claude-opus-5-6')
    answer('claude-opus-5-6')
    expect(lastStatus()).toMatchObject({ model: 'opus', answeredModel: 'claude-opus-5-6', modelDiffers: false })
    const before = sent.filter(m => m.type === 'session_status').length
    answer('claude-opus-5-6')
    expect(sent.filter(m => m.type === 'session_status')).toHaveLength(before)
  })

  it('a troca do filtro de segurança aparece, e os inits seguintes não a escondem', () => {
    const mgr = manager()
    const { localId } = mgr.start(project, { model: 'opus' })
    init('claude-opus-5-6')
    answer('claude-opus-4-8')
    expect(lastStatus()).toMatchObject({ answeredModel: 'claude-opus-4-8', modelDiffers: true })
    init('claude-opus-4-8')
    answer('claude-opus-4-8')
    expect(mgr.get(localId)).toMatchObject({ answeredModel: 'claude-opus-4-8', modelDiffers: true })
  })

  it('o aviso da CLI diz qual era o modelo original, mesmo sem um init antes', () => {
    const mgr = manager()
    const { localId } = mgr.start(project, { model: 'opus' })
    stub.emit('event', { kind: 'system', subtype: 'model_refusal_fallback', raw: { originalModel: 'claude-opus-5-6', fallbackModel: 'claude-opus-4-8' } })
    answer('claude-opus-4-8')
    expect(mgr.get(localId)).toMatchObject({ answeredModel: 'claude-opus-4-8', modelDiffers: true })
  })

  it('subagente e mensagem sintética não contam como resposta do terminal', () => {
    const mgr = manager()
    const { localId } = mgr.start(project, { model: 'opus' })
    init('claude-opus-5-6')
    answer('claude-haiku-5-5', { parent_tool_use_id: 't1' })
    answer('<synthetic>')
    expect(mgr.get(localId)).toMatchObject({ answeredModel: null, modelDiffers: false })
  })

  it('sobrevive ao reinício do serviço', () => {
    const { localId } = manager().start(project, { model: 'opus' })
    init('claude-opus-5-6')
    answer('claude-opus-4-8')
    expect(manager().get(localId)).toMatchObject({ status: 'dead', answeredModel: 'claude-opus-4-8', modelDiffers: true })
  })

  it('reaberta ainda no modelo substituto, a diferença continua à vista', () => {
    const { localId } = manager().start(project, { model: 'opus' })
    init('claude-opus-5-6')
    answer('claude-opus-4-8')
    const mgr = manager()
    mgr.revive(localId)
    init('claude-opus-4-8')
    answer('claude-opus-4-8')
    expect(mgr.get(localId)).toMatchObject({ answeredModel: 'claude-opus-4-8', modelDiffers: true })
  })

  it('reaberta no modelo certo, a resposta antiga deixa de acusar', () => {
    const { localId } = manager().start(project, { model: 'opus' })
    init('claude-opus-5-6')
    answer('claude-opus-4-8')
    const mgr = manager()
    mgr.revive(localId)
    init('claude-opus-5-6')
    expect(lastStatus()).toMatchObject({ answeredModel: null, modelDiffers: false })
    answer('claude-opus-5-6')
    expect(mgr.get(localId)).toMatchObject({ answeredModel: 'claude-opus-5-6', modelDiffers: false })
  })

  it('escolher o modelo zera o que respondeu antes; a próxima resposta diz o novo', async () => {
    const mgr = manager()
    const { localId } = mgr.start(project, { model: 'opus' })
    init('claude-opus-5-6')
    answer('claude-opus-4-8')
    await mgr.setSessionOptions(localId, { model: 'sonnet' })
    expect(lastStatus()).toMatchObject({ model: 'sonnet', answeredModel: null, modelDiffers: false })
    init('claude-sonnet-5-6')
    answer('claude-sonnet-5-6')
    expect(mgr.get(localId)).toMatchObject({ answeredModel: 'claude-sonnet-5-6', modelDiffers: false })
  })
})
