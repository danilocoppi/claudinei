import { describe, it, expect } from 'vitest'
import { isProjectActive, filterEntries, buildEntries, projectsOf, dropAnchor, entryKey, placeEntry, type Entry } from '../sidebarEntries'
import type { Project, SessionInfo, SessionStatus } from '../types'
import type { Group } from '../api'

const proj = (id: number, groupId?: number): Project =>
  ({ id, name: `P${id}`, path: `/tmp/${id}`, color: '#fff', icon: '📁', groupId })

const sess = (localId: string, projectId: number, status: SessionStatus): SessionInfo =>
  ({ localId, projectId, status, engineSessionId: 'c', updatedAt: '2026-08-07', engine: 'claude' })

const byId = (...list: SessionInfo[]): Record<string, SessionInfo> =>
  Object.fromEntries(list.map((s) => [s.localId, s]))

const group = (id: number): Group => ({ id, name: `G${id}` })

describe('isProjectActive', () => {
  const LIVE: SessionStatus[] = ['starting', 'idle', 'working', 'needs_attention', 'in_terminal']

  for (const status of LIVE) {
    it(`considera ativo um projeto com sessão ${status}`, () => {
      expect(isProjectActive(1, byId(sess('s1', 1, status)))).toBe(true)
    })
  }

  for (const status of ['stopped', 'dead'] as SessionStatus[]) {
    it(`não considera ativo um projeto cuja única sessão está ${status}`, () => {
      expect(isProjectActive(1, byId(sess('s1', 1, status)))).toBe(false)
    })
  }

  it('não considera ativo um projeto sem nenhuma sessão', () => {
    expect(isProjectActive(1, byId(sess('s1', 2, 'working')))).toBe(false)
  })

  it('considera ativo quando UMA das engines está viva e a outra parou', () => {
    expect(isProjectActive(1, byId(sess('s1', 1, 'dead'), sess('s2', 1, 'working')))).toBe(true)
  })

  /**
   * O terminal ABERTO já foi fixado como ativo, para o card não sumir embaixo de
   * quem lia o chat dele. Saiu: desligar todas as engines de um terminal e vê-lo
   * seguir na lista de "somente ativos" é o filtro mentindo sobre o que mostra.
   * Quem desligou sabe que desligou — e o chat continua aberto, com o ▶ de reviver
   * nas abas do cabeçalho.
   */
  it('terminal sem engine viva não é ativo, nem sendo o que está aberto', () => {
    expect(isProjectActive(1, byId(sess('s1', 1, 'stopped')))).toBe(false)
    expect(isProjectActive(1, byId(sess('s1', 1, 'dead')))).toBe(false)
  })
})

describe('filterEntries', () => {
  it('filtra fixados parados e combina fixado com ativo sem mudar a ordem', () => {
    const entries: Entry[] = [
      { kind: 'project', p: proj(1) },
      { kind: 'project', p: proj(2) },
      { kind: 'project', p: proj(3) },
    ]
    const sessions = byId(sess('a', 1, 'stopped'), sess('b', 2, 'working'), sess('c', 3, 'working'))
    const pinned = (id: number) => id === 1 || id === 3
    expect(filterEntries(entries, sessions, false, true, '', pinned).map((e) => e.kind === 'project' && e.p.id)).toEqual([1, 3])
    expect(filterEntries(entries, sessions, true, true, '', pinned).map((e) => e.kind === 'project' && e.p.id)).toEqual([3])
    expect(entries).toHaveLength(3)
  })

  it('mantém terminal solto com sessão viva e remove o parado', () => {
    const entries: Entry[] = [
      { kind: 'project', p: proj(1) },
      { kind: 'project', p: proj(2) },
    ]
    const out = filterEntries(entries, byId(sess('s1', 1, 'working'), sess('s2', 2, 'stopped')))
    expect(out).toEqual([{ kind: 'project', p: proj(1) }])
  })

  it('remove o grupo inteiro quando nenhum filho está ativo', () => {
    const entries: Entry[] = [
      { kind: 'group', g: group(10), items: [proj(1, 10), proj(2, 10)] },
    ]
    const out = filterEntries(entries, byId(sess('s1', 1, 'stopped'), sess('s2', 2, 'dead')))
    expect(out).toEqual([])
  })

  it('mantém o grupo com apenas os filhos ativos', () => {
    const entries: Entry[] = [
      { kind: 'group', g: group(10), items: [proj(1, 10), proj(2, 10), proj(3, 10)] },
    ]
    const out = filterEntries(entries, byId(sess('s1', 1, 'stopped'), sess('s2', 2, 'working'), sess('s3', 3, 'idle')))
    expect(out).toEqual([
      { kind: 'group', g: group(10), items: [proj(2, 10), proj(3, 10)] },
    ])
  })

  it('remove grupo sem nenhum filho (o vazio de admin)', () => {
    const entries: Entry[] = [{ kind: 'group', g: group(10), items: [] }]
    expect(filterEntries(entries, {})).toEqual([])
  })

  it('preserva a ordem original das entradas sobreviventes', () => {
    const entries: Entry[] = [
      { kind: 'project', p: proj(1) },
      { kind: 'group', g: group(10), items: [proj(2, 10)] },
      { kind: 'project', p: proj(3) },
    ]
    const out = filterEntries(entries, byId(sess('s1', 1, 'working'), sess('s2', 2, 'idle'), sess('s3', 3, 'working')))
    expect(out.map((e) => (e.kind === 'group' ? `g${e.g.id}` : e.kind === 'sector' ? `s${e.s.id}` : `p${e.p.id}`))).toEqual(['p1', 'g10', 'p3'])
  })

  /** Grupo em que todas as engines foram desligadas some inteiro, como qualquer outro. */
  it('grupo sem nenhum terminal vivo sai da lista filtrada', () => {
    const entries: Entry[] = [
      { kind: 'group', g: group(10), items: [proj(1, 10), proj(2, 10)] },
    ]
    expect(filterEntries(entries, byId(sess('s1', 1, 'stopped'), sess('s2', 2, 'dead')))).toEqual([])
  })

  it('não muta o array de entradas recebido', () => {
    const entries: Entry[] = [
      { kind: 'group', g: group(10), items: [proj(1, 10), proj(2, 10)] },
    ]
    filterEntries(entries, byId(sess('s1', 1, 'working'), sess('s2', 2, 'stopped')))
    expect(entries[0].kind === 'group' && entries[0].items).toHaveLength(2)
  })
})

/**
 * Setor é um nível acima do grupo: contém grupos E terminais. O filtro precisa
 * entendê-lo, senão ligar "somente ativos" passaria a mostrar setores vazios —
 * o oposto do que ele existe para fazer.
 */
describe('filterEntries com setores', () => {
  const sector = (id: number): Group => ({ id, name: `S${id}` })

  const secEntry = (id: number, children: Entry[]): Entry =>
    ({ kind: 'sector', s: sector(id), children } as Entry)

  it('remove o setor inteiro quando nada dentro dele está ativo', () => {
    const entries: Entry[] = [
      secEntry(1, [
        { kind: 'group', g: group(10), items: [proj(1, 10)] },
        { kind: 'project', p: proj(2) },
      ]),
    ]
    const out = filterEntries(entries, byId(sess('s1', 1, 'stopped'), sess('s2', 2, 'dead')))
    expect(out).toEqual([])
  })

  it('mantém o setor só com o que está ativo', () => {
    const entries: Entry[] = [
      secEntry(1, [
        { kind: 'group', g: group(10), items: [proj(1, 10), proj(2, 10)] },
        { kind: 'project', p: proj(3) },
      ]),
    ]
    const out = filterEntries(entries, byId(
      sess('s1', 1, 'working'), sess('s2', 2, 'stopped'), sess('s3', 3, 'dead'),
    ))
    expect(out).toHaveLength(1)
    const sec = out[0] as Extract<Entry, { kind: 'sector' }>
    expect(sec.children).toHaveLength(1)
    const g = sec.children[0] as Extract<Entry, { kind: 'group' }>
    expect(g.items.map((p) => p.id)).toEqual([1])
  })

  it('mantém terminal solto ativo dentro do setor', () => {
    const entries: Entry[] = [secEntry(1, [{ kind: 'project', p: proj(5) }])]
    const out = filterEntries(entries, byId(sess('s5', 5, 'idle')))
    expect(out).toHaveLength(1)
  })

  it('não muta o setor recebido', () => {
    const entries: Entry[] = [secEntry(1, [
      { kind: 'project', p: proj(1) }, { kind: 'project', p: proj(2) },
    ])]
    filterEntries(entries, byId(sess('s1', 1, 'working'), sess('s2', 2, 'stopped')))
    const sec = entries[0] as Extract<Entry, { kind: 'sector' }>
    expect(sec.children).toHaveLength(2)
  })
})

/**
 * A árvore que a sidebar desenha vem de três listas planas (projects/groups/sectors).
 * Montá-la aqui, e não dentro do componente, é o que torna testável a regra que mais
 * quebra na tela: um item aparecer DUAS vezes (dentro do setor e na raiz).
 */
describe('buildEntries', () => {
  const g = (id: number, sortOrder: number, sectorId?: number): Group =>
    ({ id, name: `G${id}`, sortOrder, sectorId: sectorId ?? null })
  const s = (id: number, sortOrder: number): Group => ({ id, name: `S${id}`, sortOrder })
  const p = (id: number, sortOrder: number, opts: { groupId?: number; sectorId?: number } = {}): Project =>
    ({ id, name: `P${id}`, path: `/tmp/${id}`, color: '#fff', icon: '📁', sortOrder, ...opts })

  it('aninha grupo e terminal dentro do setor, sem repetir na raiz', () => {
    const out = buildEntries(
      [p(1, 2, { groupId: 10 }), p(2, 3, { sectorId: 100 }), p(3, 5)],
      [g(10, 1, 100)],
      [s(100, 0)],
    )
    expect(out.map((e) => (e.kind === 'sector' ? `s${e.s.id}` : e.kind === 'group' ? `g${e.g.id}` : `p${e.p.id}`)))
      .toEqual(['s100', 'p3'])
    const sec = out[0] as Extract<Entry, { kind: 'sector' }>
    expect(sec.children.map((c) => (c.kind === 'group' ? `g${c.g.id}` : `p${c.p.id}`))).toEqual(['g10', 'p2'])
    const grp = sec.children[0] as Extract<Entry, { kind: 'group' }>
    expect(grp.items.map((x) => x.id)).toEqual([1])
  })

  it('ordena cada nível pelo sortOrder unificado', () => {
    const out = buildEntries(
      [p(1, 9), p(2, 1, { sectorId: 100 }), p(3, 4, { sectorId: 100 })],
      [],
      [s(100, 5)],
    )
    // p1 (9) depois do setor (5); dentro do setor, p2 (1) antes de p3 (4)
    expect(out.map((e) => e.kind)).toEqual(['sector', 'project'])
    const sec = out[0] as Extract<Entry, { kind: 'sector' }>
    expect(sec.children.map((c) => (c.kind === 'project' ? c.p.id : 0))).toEqual([2, 3])
  })

  it('trata como raiz o item que aponta para um setor/grupo inexistente (dado órfão)', () => {
    const out = buildEntries([p(1, 1, { sectorId: 999 }), p(2, 2, { groupId: 888 })], [], [])
    expect(out.map((e) => e.kind)).toEqual(['project', 'project'])
  })

  it('o grupo dentro de um setor leva junto os terminais dele, não os deixa na raiz', () => {
    const out = buildEntries([p(1, 2, { groupId: 10 })], [g(10, 1, 100)], [s(100, 0)])
    expect(out).toHaveLength(1)
    expect(projectsOf(out[0]).map((x) => x.id)).toEqual([1])
  })
})

/**
 * Arraste em três níveis. O risco real aqui não é a inserção errada e sim a árvore
 * ficar inconsistente — item em dois lugares, ou sumido —, porque isso vira ordem
 * embaralhada gravada no banco: trabalho manual do operador perdido.
 */
describe('dropAnchor / placeEntry', () => {
  const g = (id: number, items: Project[] = []): Extract<Entry, { kind: 'group' }> =>
    ({ kind: 'group', g: { id, name: `G${id}` }, items })
  const pr = (id: number): Project => ({ id, name: `P${id}`, path: `/tmp/${id}`, color: '#fff', icon: '📁' })
  const pe = (id: number): Extract<Entry, { kind: 'project' }> => ({ kind: 'project', p: pr(id) })
  const sec = (id: number, children: Array<Extract<Entry, { kind: 'group' | 'project' }>>): Entry =>
    ({ kind: 'sector', s: { id, name: `S${id}` }, children })
  const flat = (entries: Entry[]): string => entries.map((e) => entryKey(e) + (e.kind === 'sector' ? `[${flat(e.children)}]`
    : e.kind === 'group' ? `[${e.items.map((p) => `p-${p.id}`).join(' ')}]` : '')).join(' ')

  const tree = (): Entry[] => [sec(100, [g(10, [pr(1)]), pe(2)]), g(20, [pr(3)]), pe(4), sec(200, [pe(5)])]
  it('a árvore de partida', () => expect(flat(tree())).toBe('s-100[g-10[p-1] p-2] g-20[p-3] p-4 s-200[p-5]'))

  it.each([
    // Setores e grupos entre si: antes e depois, sem depender de onde vieram.
    ['s-200', 's-100', 'before', 's-200[p-5] s-100[g-10[p-1] p-2] g-20[p-3] p-4'],
    ['s-100', 's-200', 'after', 'g-20[p-3] p-4 s-200[p-5] s-100[g-10[p-1] p-2]'],
    ['s-100', 'g-20', 'after', 'g-20[p-3] s-100[g-10[p-1] p-2] p-4 s-200[p-5]'],
    ['g-20', 's-100', 'before', 'g-20[p-3] s-100[g-10[p-1] p-2] p-4 s-200[p-5]'],
    ['g-20', 's-200', 'after', 's-100[g-10[p-1] p-2] p-4 s-200[p-5] g-20[p-3]'],
    ['g-20', 'g-10', 'before', 's-100[g-20[p-3] g-10[p-1] p-2] p-4 s-200[p-5]'],
    ['g-10', 'p-4', 'before', 's-100[p-2] g-20[p-3] g-10[p-1] p-4 s-200[p-5]'],
    // Dentro: no fim do contêiner, com os filhos junto.
    ['g-20', 's-100', 'inside', 's-100[g-10[p-1] p-2 g-20[p-3]] p-4 s-200[p-5]'],
    ['p-4', 'g-10', 'inside', 's-100[g-10[p-1 p-4] p-2] g-20[p-3] s-200[p-5]'],
    ['p-2', 's-100', 'inside', 's-100[g-10[p-1] p-2] g-20[p-3] p-4 s-200[p-5]'],
    // Terminal entre terminais e para fora do grupo.
    ['p-4', 'p-1', 'after', 's-100[g-10[p-1 p-4] p-2] g-20[p-3] s-200[p-5]'],
    ['p-1', 'g-10', 'after', 's-100[g-10[] p-1 p-2] g-20[p-3] p-4 s-200[p-5]'],
    // As pontas da lista.
    ['p-1', 'root', 'before', 'p-1 s-100[g-10[] p-2] g-20[p-3] p-4 s-200[p-5]'],
    ['g-10', 'root', 'after', 's-100[p-2] g-20[p-3] p-4 s-200[p-5] g-10[p-1]'],
  ] as const)('%s em %s (%s)', (drag, key, side, wanted) => {
    const before = tree(), out = placeEntry(before, drag, key, side)
    expect(flat(out)).toBe(wanted)
    // Cada terminal num lugar só, e a árvore recebida intacta.
    expect(out.flatMap(projectsOf).map((p) => p.id).sort()).toEqual([1, 2, 3, 4, 5])
    expect(before).toEqual(tree())
  })

  it('o alvo sobe até o nível que aceita o que se arrasta', () => {
    const at = (drag: string, over: string) => dropAnchor(tree(), drag, over)
    // Grupo não entra em grupo: sobre um terminal agrupado, vale o grupo dele. Setor só vive na raiz.
    expect(at('g-20', 'p-1')).toEqual({ key: 'g-10', holds: false })
    expect(at('g-20', 'g-10')).toEqual({ key: 'g-10', holds: false })
    expect(at('s-200', 'p-1')).toEqual({ key: 's-100', holds: false })
    expect(at('s-200', 'g-20')).toEqual({ key: 'g-20', holds: false })
    // Estes recebem por dentro.
    expect(at('g-20', 's-100')).toEqual({ key: 's-100', holds: true })
    expect(at('p-4', 'g-10')).toEqual({ key: 'g-10', holds: true })
    expect(at('p-4', 'p-1')).toEqual({ key: 'p-1', holds: false })
    // Sobre si mesmo ou sobre o que está dentro de si, nada.
    for (const over of ['g-10', 'p-1']) expect(at('g-10', over)).toBeNull()
    for (const over of ['s-100', 'g-10', 'p-1', 'p-2']) expect(at('s-100', over)).toBeNull()
    expect(at('p-4', 'p-99')).toBeNull()
  })
})

describe('filterEntries com busca por nome', () => {
  const named = (id: number, name: string, extra: Partial<Project> = {}): Project =>
    ({ id, name, path: `/tmp/${id}`, color: '#fff', icon: '📁', ...extra })
  const ids = (list: Entry[]) => list.flatMap(projectsOf).map((p) => p.id)
  const nada = byId()

  const tree = (): Entry[] => [
    {
      kind: 'sector', s: { id: 100, name: 'Daily Work' },
      children: [
        { kind: 'group', g: { id: 10, name: 'Veaxa' }, items: [named(1, 'Vaexa - Admin', { groupId: 10 }), named(2, 'Vaexa - Backend', { groupId: 10 })] },
        { kind: 'project', p: named(3, 'Operação Noturna', { sectorId: 100 }) },
      ],
    },
    { kind: 'group', g: { id: 20, name: 'AIFinex' }, items: [named(4, 'AIFinex - BACKEND', { groupId: 20 }), named(5, 'AIFinex - Frontend', { groupId: 20 })] },
    { kind: 'project', p: named(6, 'Azivon - backend-api') },
  ]

  it('acha o trecho em qualquer posição do nome, sem diferenciar maiúsculas', () => {
    expect(ids(filterEntries(tree(), nada, false, false, 'backend'))).toEqual([2, 4, 6])
    expect(ids(filterEntries(tree(), nada, false, false, 'BaCk'))).toEqual([2, 4, 6])
    expect(ids(filterEntries(tree(), nada, false, false, 'end-a'))).toEqual([6])
  })

  it('ignora acentos e aceita várias palavras em qualquer ordem', () => {
    expect(ids(filterEntries(tree(), nada, false, false, 'operacao'))).toEqual([3])
    expect(ids(filterEntries(tree(), nada, false, false, 'backend vaexa'))).toEqual([2])
  })

  it('nome de grupo ou setor que bate traz todos os terminais dele', () => {
    expect(ids(filterEntries(tree(), nada, false, false, 'veaxa'))).toEqual([1, 2])
    expect(ids(filterEntries(tree(), nada, false, false, 'daily'))).toEqual([1, 2, 3])
  })

  it('combina com fixados e devolve a árvore sem contêineres vazios', () => {
    const out = filterEntries(tree(), nada, false, true, 'backend', (id) => id === 4)
    expect(ids(out)).toEqual([4])
    expect(out.map(entryKeyOf)).toEqual(['g-20'])
  })

  it('busca vazia ou só com espaços não esconde nada', () => {
    expect(ids(filterEntries(tree(), nada, false, false, '   '))).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('sem resultado, devolve lista vazia', () => {
    expect(filterEntries(tree(), nada, false, false, 'zzz')).toEqual([])
  })
})

function entryKeyOf(e: Entry): string {
  return e.kind === 'sector' ? `s-${e.s.id}` : e.kind === 'group' ? `g-${e.g.id}` : `p-${e.p.id}`
}
