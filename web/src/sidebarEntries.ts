import type { Project, SessionInfo } from './types'
import type { Group } from './api'
import { liveSessionsOf } from './engineSession'
import { matchesSearch } from './mentions'

/**
 * A sidebar é uma lista de ENTRADAS num espaço único de posições: um setor (com
 * grupos e terminais dentro), um grupo (com os filhos na ordem) ou um terminal
 * solto — é o que permite arrastar qualquer um deles para qualquer lugar entre os
 * outros.
 *
 * A profundidade é fixa: setor não aninha em setor, grupo não aninha em grupo.
 */
export type Entry =
  | { kind: 'sector'; s: Group; children: Array<Extract<Entry, { kind: 'group' | 'project' }>> }
  | { kind: 'group'; g: Group; items: Project[] }
  | { kind: 'project'; p: Project }

export const entryKey = (e: Entry): string =>
  e.kind === 'sector' ? `s-${e.s.id}` : e.kind === 'group' ? `g-${e.g.id}` : `p-${e.p.id}`
export const entryOrder = (e: Entry): number =>
  (e.kind === 'sector' ? e.s.sortOrder : e.kind === 'group' ? e.g.sortOrder : e.p.sortOrder) ?? 0

/** Todos os terminais debaixo da entrada, incluindo os dentro de grupos de um setor. */
export function projectsOf(e: Entry): Project[] {
  if (e.kind === 'project') return [e.p]
  if (e.kind === 'group') return e.items
  return e.children.flatMap(projectsOf)
}

/**
 * O projeto tem agente de pé? Reusa `liveSessionsOf` de propósito: o filtro passa a
 * coincidir exatamente com a bolinha de status que o card já mostra — se a noção de
 * "vivo" mudar, filtro e bolinha mudam juntos.
 *
 * O terminal ABERTO já foi fixado aqui, para o card não sumir embaixo de quem
 * estava lendo o chat dele. Foi retirado: com o filtro ligado, um terminal cujas
 * engines foram todas desligadas continuava na lista — e "somente ativos" que
 * mostra um terminal sem agente nenhum mente sobre o que está mostrando.
 *
 * O que se perde é pequeno: quem desligou sabe que desligou, o chat continua
 * aberto, e o cabeçalho dele mantém as abas de engine com o ▶ para reviver.
 */
export function isProjectActive(projectId: number, sessions: Record<string, SessionInfo>): boolean {
  return liveSessionsOf(projectId, sessions).length > 0
}

/**
 * As entradas visíveis com os filtros ligados: terminais soltos que passam e
 * contêineres com ao menos um filho que passa, já com `items`/`children` reduzidos.
 * Contêiner sem nenhum filho visível some inteiro (inclusive o vazio, que só existe
 * como alvo de arraste — e o arraste fica desabilitado enquanto se filtra).
 *
 * A busca (`query`) olha o NOME: do terminal, ou do grupo/setor onde ele mora. Um
 * contêiner cujo nome bate traz todos os filhos — procurar "Veaxa" tem de achar os
 * terminais do grupo Veaxa mesmo que eles se chamem "Vaexa - Admin". Ativos e
 * fixados continuam valendo dentro dele.
 *
 * "Só fixados" (`favoritesOnly`) lê o pin do usuário por `isPinned`, não a ⭐
 * global de `projects.favorite`, que a lateral deixou de usar.
 *
 * Não muta a entrada: a lista completa segue sendo a fonte do `applyOrder`.
 */
export function filterEntries(
  entries: Entry[],
  sessions: Record<string, SessionInfo>,
  activeOnly = true,
  favoritesOnly = false,
  query = '',
  isPinned: (id: number) => boolean = () => false,
): Entry[] {
  const passes = (p: Project) => (!activeOnly || isProjectActive(p.id, sessions)) && (!favoritesOnly || isPinned(p.id))
  const hasQuery = query.trim() !== ''
  const named = (name: string) => !hasQuery || matchesSearch(name, query)
  // Recursivo porque a árvore tem três níveis: um setor sobrevive se sobrar algo
  // dentro dele — seja um terminal solto, seja um grupo com filho visível.
  // `inMatch` = algum contêiner acima já bateu com a busca.
  const keep = (e: Entry, inMatch: boolean): Entry | null => {
    if (e.kind === 'project') return passes(e.p) && (inMatch || named(e.p.name)) ? e : null
    if (e.kind === 'group') {
      const groupMatch = inMatch || (hasQuery && named(e.g.name))
      const items = e.items.filter((p) => passes(p) && (groupMatch || named(p.name)))
      return items.length > 0 ? { ...e, items } : null
    }
    const sectorMatch = hasQuery && named(e.s.name)
    const children = e.children.map((c) => keep(c, sectorMatch)).filter(Boolean) as Array<Extract<Entry, { kind: 'group' | 'project' }>>
    return children.length > 0 ? { ...e, children } : null
  }
  return entries.map((e) => keep(e, false)).filter(Boolean) as Entry[]
}

/**
 * Monta a árvore da sidebar a partir das três listas planas do store. Cada item
 * aparece EXATAMENTE uma vez: o pertencimento é lido de cima para baixo (setor →
 * grupo → terminal) e quem já foi colocado não volta a ser considerado na raiz.
 *
 * Referência órfã (setor/grupo que não existe mais na lista) cai na raiz em vez de
 * sumir: um terminal invisível é pior que um terminal fora de lugar.
 */
export function buildEntries(projects: Project[], groups: Group[], sectors: Group[]): Entry[] {
  const byOrder = (a: Entry, b: Entry) => entryOrder(a) - entryOrder(b)
  const groupExists = (id: number | null | undefined) => id != null && groups.some((g) => g.id === id)
  const sectorExists = (id: number | null | undefined) => id != null && sectors.some((s) => s.id === id)
  const itemsOf = (groupId: number) => projects.filter((p) => p.groupId === groupId).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))

  const groupEntry = (g: Group): Entry => ({ kind: 'group', g, items: itemsOf(g.id) })

  const sectorEntries = sectors.map((s): Entry => ({
    kind: 'sector',
    s,
    children: [
      ...groups.filter((g) => g.sectorId === s.id).map(groupEntry),
      ...projects.filter((p) => !groupExists(p.groupId) && p.sectorId === s.id).map((p): Entry => ({ kind: 'project', p })),
    ].sort(byOrder) as Array<Extract<Entry, { kind: 'group' | 'project' }>>,
  }))

  return [
    ...sectorEntries,
    ...groups.filter((g) => !sectorExists(g.sectorId)).map(groupEntry),
    ...projects
      .filter((p) => !groupExists(p.groupId) && !sectorExists(p.sectorId))
      .map((p): Entry => ({ kind: 'project', p })),
  ].sort((a, b) => {
    const d = byOrder(a, b)
    if (d !== 0) return d
    // Empate (dados anteriores à ordenação unificada): contêineres primeiro.
    const rank = (e: Entry) => (e.kind === 'sector' ? 0 : e.kind === 'group' ? 1 : 2)
    return rank(a) - rank(b)
  })
}

// ---------------------------------------------------------------------------
// Arraste em três níveis
//
// A regra que governa tudo: cada tipo só vive onde cabe — setor na raiz, grupo na
// raiz ou num setor, terminal em qualquer lugar. Soltar num alvo "fundo demais"
// não é erro; a entrada sobe até o contêiner mais profundo que a aceita (soltar um
// grupo sobre um terminal agrupado põe o grupo ao lado do grupo daquele terminal).
// A conta é sempre feita na árvore COMPLETA: com um filtro ligado, os escondidos
// guardam o lugar que tinham entre os vizinhos.
// ---------------------------------------------------------------------------

type EntryKind = 'sector' | 'group' | 'project'

const kindOfKey = (key: string): EntryKind =>
  key.startsWith('s-') ? 'sector' : key.startsWith('g-') ? 'group' : 'project'

/** O contêiner (`root`, `s-N` ou `g-N`) aceita uma entrada desse tipo? */
export const canHold = (container: string, kind: EntryKind): boolean =>
  container === 'root' ? true : container.startsWith('s-') ? kind !== 'sector' : kind === 'project'

/** Remove a entrada de onde quer que esteja na árvore; devolve o resto e o que saiu. */
export function detachEntry(entries: Entry[], key: string): { rest: Entry[]; grabbed: Entry | null } {
  let grabbed: Entry | null = null
  const pid = key.startsWith('p-') ? Number(key.slice(2)) : null
  const walk = (list: Entry[]): Entry[] =>
    list.flatMap((e): Entry[] => {
      if (entryKey(e) === key) { grabbed = e; return [] }
      if (e.kind === 'group') {
        const found = pid !== null ? e.items.find((p) => p.id === pid) : undefined
        if (!found) return [e]
        grabbed = { kind: 'project', p: found }
        return [{ ...e, items: e.items.filter((p) => p.id !== pid) }]
      }
      if (e.kind === 'sector') {
        return [{ ...e, children: walk(e.children) as Array<Extract<Entry, { kind: 'group' | 'project' }>> }]
      }
      return [e]
    })
  const rest = walk(entries)
  return { rest, grabbed }
}

/** Cadeia de ancestrais até a chave: cada elo diz em que contêiner aquele nível vive. */
function chainOf(entries: Entry[], key: string): Array<{ container: string; key: string }> | null {
  const walk = (list: Entry[], container: string): Array<{ container: string; key: string }> | null => {
    for (const e of list) {
      const k = entryKey(e)
      if (k === key) return [{ container, key: k }]
      if (e.kind === 'sector') {
        const deeper = walk(e.children, k)
        if (deeper) return [{ container, key: k }, ...deeper]
      } else if (e.kind === 'group') {
        if (e.items.some((p) => `p-${p.id}` === key)) return [{ container, key: k }, { container: k, key }]
      }
    }
    return null
  }
  return walk(entries, 'root')
}

/** Insere `grabbed` no contêiner, na posição `at`. Contêiner grupo só aceita terminal. */
function insertInto(entries: Entry[], container: string, at: number, grabbed: Entry): Entry[] {
  if (container === 'root') return [...entries.slice(0, at), grabbed, ...entries.slice(at)]
  return entries.map((e): Entry => {
    if (e.kind === 'sector' && entryKey(e) === container) {
      const kids = e.children as Entry[]
      return { ...e, children: [...kids.slice(0, at), grabbed, ...kids.slice(at)] as Array<Extract<Entry, { kind: 'group' | 'project' }>> }
    }
    if (e.kind === 'group' && entryKey(e) === container && grabbed.kind === 'project') {
      return { ...e, items: [...e.items.slice(0, at), grabbed.p, ...e.items.slice(at)] }
    }
    if (e.kind === 'sector') return { ...e, children: insertInto(e.children as Entry[], container, at, grabbed) as Array<Extract<Entry, { kind: 'group' | 'project' }>> }
    return e
  })
}

/** Chaves dos filhos diretos de um contêiner (`root`, `s-N` ou `g-N`), na ordem. */
function childKeysOf(entries: Entry[], container: string): string[] {
  if (container === 'root') return entries.map(entryKey)
  for (const e of entries) {
    if (e.kind === 'project') continue
    const children: Entry[] = e.kind === 'sector' ? e.children : e.items.map((p) => ({ kind: 'project', p }))
    if (entryKey(e) === container) return children.map(entryKey)
    const deeper = childKeysOf(children, container)
    if (deeper.length) return deeper
  }
  return []
}

export type Side = 'before' | 'after' | 'inside'

/**
 * O alvo do arraste com o cursor sobre `overKey`: do fundo para cima, o primeiro nível
 * cujo contêiner aceita o que está sendo arrastado — é o que traduz "soltei aqui" em
 * "cabe aqui". `holds` diz que a própria entrada sob o cursor pode recebê-lo por dentro.
 * Sobre si mesmo, ou sobre algo de dentro de si, não há alvo.
 */
export function dropAnchor(entries: Entry[], dragKey: string, overKey: string): { key: string; holds: boolean } | null {
  const kind = kindOfKey(dragKey)
  const anchor = chainOf(entries, overKey)?.reverse().find((link) => canHold(link.container, kind))
  if (!anchor || anchor.key === dragKey) return null
  return { key: anchor.key, holds: anchor.key === overKey && kindOfKey(overKey) !== 'project' && canHold(overKey, kind) }
}

/**
 * Põe `dragKey` antes ou depois de `key`, ou dentro dele, no fim. `root` é a lista
 * inteira: antes é o topo, depois é o fim. O lado vem de onde o cursor está, e não de
 * onde a entrada saiu: a linha na tela mostra o lugar, e é nele que ela cai.
 */
export function placeEntry(entries: Entry[], dragKey: string, key: string, side: Side): Entry[] {
  const { rest, grabbed } = detachEntry(entries, dragKey)
  const link = key === 'root' ? null : chainOf(rest, key)?.at(-1)
  if (!grabbed || link === undefined) return entries
  if (!link) return side === 'before' ? [grabbed, ...rest] : [...rest, grabbed]
  if (side === 'inside') return insertInto(rest, key, childKeysOf(rest, key).length, grabbed)
  return insertInto(rest, link.container, childKeysOf(rest, link.container).indexOf(key) + (side === 'after' ? 1 : 0), grabbed)
}

/* ------------------------------------------------------------------------- *
 * A régua: a mesma árvore, achatada, para a barra lateral estreita
 * ------------------------------------------------------------------------- */

/**
 * Uma guia de profundidade: o traço vertical de UM contêiner que envolve a linha.
 *
 * Na régua não há recuo para gastar — 100px não comportam rosto, ícone e três níveis de margem —,
 * então a profundidade vira CONTAGEM: zero traços é raiz, um é dentro de um
 * contêiner, dois é dentro de um contêiner dentro de outro. A cor é a que o
 * próprio grupo/setor já tem, então o traço também diz DE QUEM ele é.
 *
 * `start` e `end` marcam as pontas do trecho: é o que permite arredondá-las e ler
 * o traço como um colchete fechado em vez de um corte de linha infinita.
 */
export interface RailGuide { color: string; start: boolean; end: boolean }

export interface RailRow {
  key: string
  kind: Entry['kind']
  guides: RailGuide[]
  /** Do mais externo ao mais interno — presente em contêiner e em terminal. */
  project?: Project
  /** O grupo ou setor desta linha, quando ela é um contêiner. */
  group?: Group
  collapsed?: boolean
}

/**
 * Achata a árvore em linhas de régua, respeitando o que está fechado.
 *
 * O `end` de cada guia só é decidido no fim: um traço de setor tem que sobreviver
 * ao último filho do último grupo dele, e isso não se sabe ao descer.
 */
export function railRows(entries: Entry[], isCollapsed: (key: string) => boolean): RailRow[] {
  const linhas: RailRow[] = []

  const emite = (row: Omit<RailRow, 'guides'>, trilha: { color: string; start: boolean }[]) => {
    linhas.push({ ...row, guides: trilha.map((t) => ({ ...t, end: false })) })
  }

  const desce = (e: Entry, trilha: { color: string; start: boolean }[]) => {
    if (e.kind === 'project') return emite({ key: entryKey(e), kind: 'project', project: e.p }, trilha)

    const contêiner = e.kind === 'sector' ? e.s : e.g
    const fechado = isCollapsed(entryKey(e))
    // O traço nasce NA linha do contêiner: é o que liga o chip aos filhos dele.
    const minha = [...trilha, { color: contêiner.color ?? '#7c5cff', start: true }]
    emite({ key: entryKey(e), kind: e.kind, group: contêiner, collapsed: fechado }, minha)
    if (fechado) return
    // Os filhos herdam o traço já aberto (start = false: quem abriu foi o pai).
    const herdada = minha.map((t) => ({ ...t, start: false }))
    const filhos = e.kind === 'sector' ? e.children : e.items.map((p) => ({ kind: 'project' as const, p }))
    for (const f of filhos) desce(f, herdada)
  }

  for (const e of entries) desce(e, [])

  // As pontas de baixo: uma guia acaba quando a linha SEGUINTE não a tem mais.
  for (let i = 0; i < linhas.length; i++) {
    const seguinte = linhas[i + 1]
    for (let c = 0; c < linhas[i].guides.length; c++) {
      const continua = !!seguinte && seguinte.guides.length > c && !seguinte.guides[c].start
      linhas[i].guides[c].end = !continua
    }
  }
  return linhas
}
