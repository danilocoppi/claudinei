import { describe, expect, it } from 'vitest'
import {
  isTabAddress, isTabRequest, isLiveTabRequest, isTaskAttempt, isTabOperation, isTerminalTab,
} from '../../shared/terminal-tabs.js'
import { resolveTab } from '../src/tabs/resolve.js'
import { target, terminalTabsScenario } from './helpers/terminal-tabs.js'

const { admin, reader, manager, executor, reviewer, other, recreated, tabs, delegated } = terminalTabsScenario()
const explicit = target(executor)
const legacy = { projectId: 11, engine: 'codex' }
const live = { ...explicit, live: executor.live }
const absent = '3f7419fd-3768-4653-8237-840c1d2efb12'
const removed = { ...executor, state: 'removed', live: null }
const stopped = { ...executor, state: 'stopped', live: null }

describe('endereço de aba', () => {
  it.each([
    [explicit, { status: 'found', tab: executor }],
    [target(manager), { status: 'found', tab: manager }],
    [target(other), { status: 'found', tab: other }],
    [legacy, { status: 'ambiguous' }],
    [{ ...legacy, engine: 'claude' }, { status: 'found', tab: reviewer }],
    [{ ...legacy, projectId: 22 }, { status: 'found', tab: other }],
    [{ ...legacy, engine: 'kimi' }, { status: 'not_found' }],
    [{ ...explicit, tabId: absent }, { status: 'not_found' }],
    [{ ...explicit, projectId: 22 }, { status: 'project_conflict' }],
    [{ ...explicit, engine: 'claude' }, { status: 'engine_conflict' }],
    [live, { status: 'found', tab: executor }],
    [{ ...live, live: manager.live }, { status: 'replaced' }],
  ] as const)('resolve %j em qualquer ordem', (request, expected) => {
    for (const list of [tabs, [...tabs].reverse(), [reviewer, manager, other, executor]]) {
      expect(resolveTab(request, list, admin.projectIds)).toEqual(expected)
    }
  })

  it('o destino persiste depois de renomear, reordenar e reiniciar', () => {
    const changed = tabs.map((tab, i) => ({
      ...tab, name: 'Outro', order: tabs.length - i, live: { ...tab.live, generation: 'boot-' + i },
    })).reverse()
    for (const tab of tabs) {
      const result = resolveTab(target(tab), changed, admin.projectIds)
      expect(result).toMatchObject({ status: 'found', tab: { tabId: tab.tabId, name: 'Outro' } })
    }
    expect(resolveTab(live, changed, admin.projectIds)).toEqual({ status: 'replaced' })
    expect(resolveTab(legacy, changed, admin.projectIds)).toEqual({ status: 'ambiguous' })
  })

  it('não ressuscita ID removido, mesmo recriando nome, motor e perfil', () => {
    const replacement = { ...recreated, tabId: absent }
    for (const list of [[removed, replacement], [replacement, removed]]) {
      expect(resolveTab(explicit, list, admin.projectIds)).toEqual({ status: 'removed' })
      expect(resolveTab(target(replacement), list, admin.projectIds)).toEqual({ status: 'found', tab: replacement })
      expect(resolveTab(legacy, list, admin.projectIds)).toEqual({ status: 'found', tab: replacement })
    }
    expect(resolveTab(legacy, [removed], admin.projectIds)).toEqual({ status: 'not_found' })
    expect(resolveTab(explicit, [removed, executor], admin.projectIds)).toEqual({ status: 'invalid' })
  })

  it('parar não remove nem resolve empate para o cliente antigo', () => {
    expect(resolveTab(explicit, [stopped], admin.projectIds)).toEqual({ status: 'found', tab: stopped })
    expect(resolveTab(live, [stopped], admin.projectIds)).toEqual({ status: 'replaced' })
    expect(resolveTab(legacy, [manager, stopped], admin.projectIds)).toEqual({ status: 'ambiguous' })
    expect(resolveTab({ ...legacy, live: manager.live }, [manager, stopped], admin.projectIds))
      .toEqual({ status: 'ambiguous' })
  })

  it('nega antes de consultar a lista e não revela abas de outro projeto', () => {
    for (const list of [[], tabs, [removed], null]) {
      for (const tabId of [other.tabId, absent, executor.tabId]) {
        expect(resolveTab({ ...target(other), tabId }, list, reader.projectIds)).toEqual({ status: 'forbidden' })
      }
    }
    const hidden = resolveTab({ ...explicit, tabId: other.tabId }, tabs, reader.projectIds)
    expect(hidden).toEqual(resolveTab({ ...explicit, tabId: absent }, tabs, reader.projectIds))
    expect(hidden).toEqual({ status: 'not_found' })
    expect(resolveTab(explicit, tabs, [])).toEqual({ status: 'forbidden' })
  })

  it.each([
    { localId: 'other' }, { engineSessionId: 'other' }, { generation: 'other' },
    { engineSessionId: null }, recreated.live,
  ])('detecta substituição de %j sem usar campos de apresentação', patch => {
    const changed = { ...executor, live: { ...executor.live, ...patch } }
    expect(resolveTab(live, [changed], admin.projectIds)).toEqual({ status: 'replaced' })
  })

  it('aceita a primeira confirmação da CLI na mesma execução', () => {
    const pending = { ...executor.live, engineSessionId: null }
    const request = { ...explicit, live: pending }
    expect(resolveTab(request, [{ ...executor, live: pending }], admin.projectIds).status).toBe('found')
    expect(resolveTab(request, tabs, admin.projectIds)).toEqual({ status: 'found', tab: executor })
    for (const patch of [{ generation: 'new' }, { localId: 'new' }]) {
      expect(resolveTab({ ...request, live: { ...pending, ...patch } }, tabs, admin.projectIds).status).toBe('replaced')
    }
  })

  it('limita corrupção ao destino afetado e à resolução sem ID daquele par', () => {
    for (const bad of [
      { ...manager, order: -1 }, { ...manager, live: executor.live }, manager,
    ]) {
      for (const list of [[...tabs, bad], [bad, ...tabs]]) {
        expect(resolveTab(target(reviewer), list, admin.projectIds).status).toBe('found')
        expect(resolveTab(target(manager), list, admin.projectIds).status).toBe('invalid')
        expect(resolveTab(legacy, list, admin.projectIds).status).toBe('invalid')
      }
    }
    expect(resolveTab(explicit, [...tabs, { ...manager, name: '' }], admin.projectIds).status).toBe('found')
    const hidden = { ...other, tabId: executor.tabId, name: '' }
    expect(resolveTab(explicit, [...tabs, hidden], reader.projectIds)).toEqual({ status: 'found', tab: executor })
    expect(resolveTab(explicit, [hidden], reader.projectIds)).toEqual({ status: 'not_found' })
    expect(resolveTab(explicit, [executor, null], admin.projectIds).status).toBe('found')
  })

  it('reservar a conversa para o Raw invalida o vínculo do chat, mesmo mantendo ambos os IDs', () => {
    const raw = { ...executor, state: 'raw', live: { ...executor.live, generation: 'pty' } }
    expect(resolveTab(live, [raw], admin.projectIds)).toEqual({ status: 'replaced' })
    expect(resolveTab({ ...explicit, live: raw.live }, [raw], admin.projectIds)).toEqual({ status: 'found', tab: raw })
  })

  it('não usa nome, modelo ou ordem para desempatar em nenhuma das 24 permutações', () => {
    const renamed = { ...executor, name: 'Executor', profile: { model: 'outro', effort: 'low' } }
    const list = [manager, renamed, reviewer, other]
    let count = 0
    for (const a of list) for (const b of list) for (const c of list) for (const d of list) {
      const order = [a, b, c, d]
      if (new Set(order).size !== 4) continue
      expect(resolveTab(legacy, order, admin.projectIds)).toEqual({ status: 'ambiguous' })
      expect(resolveTab(live, order, admin.projectIds)).toEqual({ status: 'found', tab: renamed })
      count++
    }
    expect(count).toBe(24)
  })

  it('rejeita duas donas da mesma conversa, inclusive em Raw e entre projetos', () => {
    const duplicate = { ...other, state: 'raw', live: { ...other.live, engineSessionId: manager.live.engineSessionId } }
    for (const list of [[manager, duplicate], [duplicate, manager], [manager, { ...executor, live: manager.live }]]) {
      expect(resolveTab(target(manager), list, admin.projectIds)).toEqual({ status: 'invalid' })
    }
    const blank = [manager, executor].map(t => ({ ...t, live: { ...t.live, engineSessionId: null } }))
    expect(resolveTab(explicit, blank, admin.projectIds).status).toBe('found')
    const sameId = { ...reviewer, live: { ...reviewer.live, engineSessionId: manager.live.engineSessionId } }
    expect(resolveTab(target(manager), [manager, sameId], admin.projectIds).status).toBe('found')
  })
})

describe('contratos estritos', () => {
  const huge = 'x'.repeat(10_000)
  const address = { projectId: executor.projectId, tabId: executor.tabId }
  it('valida também os envelopes independentes, sem aceitar campos de outro contrato', () => {
    expect(isTabAddress(address)).toBe(true)
    expect(isTabAddress(explicit)).toBe(false)
    expect(isLiveTabRequest(live)).toBe(true)
    expect(isLiveTabRequest(explicit)).toBe(false)
    expect(isTaskAttempt(delegated.task)).toBe(true)
    expect(isTabOperation(delegated.send)).toBe(true)
    for (const bad of [0, -1, 0.1, Infinity, Number.MAX_SAFE_INTEGER + 1, '1', null]) {
      expect(isTaskAttempt({ taskId: bad, attempt: 1 })).toBe(false)
      expect(isTaskAttempt({ taskId: 1, attempt: bad })).toBe(false)
      expect(isTabAddress({ ...address, projectId: bad })).toBe(false)
    }
    for (const value of [undefined, null, false, {}, [], huge, '', ' ', 42, '../id']) {
      expect(isTabAddress({ ...address, tabId: value })).toBe(false)
      expect(isTabOperation({ operationId: value })).toBe(false)
    }
    expect(isTaskAttempt({ ...delegated.task, extra: 1 })).toBe(false)
    expect(isTabOperation({ ...delegated.send, extra: true })).toBe(false)
  })

  it('não aceita formato parcial ou valor explícito inválido como pedido legado', () => {
    for (const request of [
      undefined, null, [], '', 11, {}, address, { ...explicit, extra: 1 }, { ...legacy, tabId: undefined },
      { ...explicit, tabId: null }, { ...explicit, tabId: huge }, { ...legacy, engine: ' ' },
      { ...legacy, engine: 3 }, { ...legacy, engine: huge }, { ...legacy, live: null },
      ...['localId', 'engineSessionId', 'generation', 'extra'].flatMap(key =>
        [undefined, '', ' ', huge, 1, false].map(v => ({ ...live, live: { ...live.live, [key]: v } }))),
    ]) {
      expect(isTabRequest(request)).toBe(false)
      expect(resolveTab(request, [executor], admin.projectIds)).toEqual({ status: 'invalid' })
    }
  })

  it('exige dados próprios e não executa getters nem aceita campos ocultos', () => {
    const inherited = Object.create(explicit)
    const accessor = { ...explicit, get tabId() { throw Error('não ler') } }
    const hidden = Object.defineProperty({ ...explicit }, 'extra', { value: 1 })
    for (const request of [inherited, accessor, hidden, { ...explicit, live: undefined }]) {
      expect(resolveTab(request, tabs, admin.projectIds)).toEqual({ status: 'invalid' })
    }
    expect(isTabRequest(Object.assign(Object.create(null), explicit))).toBe(true)
  })

  it('nega uma autorização malformada sem consultar as abas', () => {
    for (const bad of [true, {}, '11', null, undefined, [11, '22']]) {
      expect(resolveTab(explicit, tabs, bad as number[])).toEqual({ status: 'forbidden' })
    }
  })

  it('não aceita aba inválida nem lista corrompida', () => {
    expect(isTerminalTab(executor)).toBe(true)
    expect(isTerminalTab({ ...executor, projectId: 0 })).toBe(false)
    for (const patch of [
      { name: '' }, { name: ' ' }, { name: huge }, { order: -1 }, { order: 1.5 },
      { profile: [] }, { profile: { model: null } }, { profile: { ...executor.profile, extra: 42 } },
      { profile: { model: huge, effort: null } }, { profile: { model: null, effort: ' ' } },
      { state: 'unknown' }, { state: 'stopped' }, { state: 'removed' }, { live: null }, { extra: 1 },
    ]) {
      const bad = { ...executor, ...patch }
      expect(isTerminalTab(bad)).toBe(false)
      expect(resolveTab(explicit, [executor, bad], admin.projectIds)).toEqual({ status: 'invalid' })
    }
    for (const list of [null, 1, 'x', {}, [executor, executor]]) {
      expect(resolveTab(explicit, list, admin.projectIds)).toEqual({ status: 'invalid' })
    }
  })
})
