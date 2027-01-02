import { deferred } from '../deferred'
import { lazy, Loading } from '../deferred'
import {sameAccess} from '../sameAccess'
import { siblingName, withSibling } from '../../../shared/terminal-tabs'
import { useResumeModel } from './ResumeModel'
import { useShallow } from 'zustand/react/shallow'
import { Suspense, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { GoalStatus, Project, SessionInfo, TerminalState } from '../types'
import { createScratchProject, deleteGroup, deleteSector, fetchGroups, fetchProjects, fetchSectors, putSidebarOrder, updateGroup, updateSector, type Group, type SidebarEntry } from '../api'
import { focusedId, useStore } from '../store'
import { displayStatusKey, dotClassOf, isWaitingForYou, liveSessionsOf, primarySessionOf, startOrReviveEngine } from '../engineSession'
import { buildEntries, dropAnchor, entryKey, filterEntries, placeEntry, projectsOf, railRows, type Entry, type RailGuide, type Side } from '../sidebarEntries'
import { movePinned, nextExpiry, splitSections, triageStateOf } from '../triageSections'
import { applyTriage, reorderPins } from '../triageActions'
import { StartSessionModal } from './StartSessionModal'
import { EngineIcon } from './EngineIcon'
import { EnginePickerMenu } from './EnginePickerMenu'
import { listedOf, pickableEngines } from '../terminalEngines'
import { LanguageSwitcher } from './LanguageSwitcher'
import { UsageCard } from './UsageCard'
import { InteractionInfo } from './InteractionInfo'
import { UserMenu } from './UserMenu'
import { IconPicker } from './IconPicker'
import { ColorField } from './ColorField'
import { Icon } from './Icon'
import { mascotFor } from '../appearance'
import { installSidebarCanvas } from '../mascots/sidebar'
import { AgentFace, faceStateOf } from './AgentFace'
import { InterruptedCardMarker } from './InterruptedNotice'
import { TaskResultCardMarker } from './TaskResultNotice'
import { UsageLimitCardMarker } from './UsageLimitNotice'
import { MoreIcon, GearIcon, StarIcon, SearchIcon, BoltIcon, FoldIcon, PlusIcon, ChatSearchIcon } from './MenuIcons'
import { TerminalMenu } from './TerminalMenu'
import { BrandMark } from './BrandMark'
import { WorkingStrip, WorkingRail } from './WorkingStrip'
import { SectionHead } from './SectionHead'
import { AwaySummary } from './AwaySummary'
import { DecisionShortcut } from './Decisions'
import { arrowNav, pressable } from '../press'

const AppearancePanel = deferred(() => import('./AppearancePanel').then(m => m.AppearancePanel))
const NewProjectModal = deferred(() => import('./NewProjectModal').then(m => m.NewProjectModal))

const TerminalSearch=lazy(()=>import('./TerminalSearch').then(m=>({default:m.TerminalSearch})))

// Grupos colapsados (estado de VISÃO): por navegador, sobrevive ao reload.
const COLLAPSED_KEY = 'claudinei:collapsedGroups'
const loadCollapsed = (): number[] => {
  try {
    const v = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x) => typeof x === 'number') : []
  } catch { return [] }
}

// Setores colapsados: chave própria porque ids de setor e de grupo são independentes
// — compartilhar a lista faria um grupo #3 colapsar o setor #3 junto.
const COLLAPSED_SECTORS_KEY = 'claudinei:collapsedSectors'
const loadCollapsedSectors = (): number[] => {
  try {
    const v = JSON.parse(localStorage.getItem(COLLAPSED_SECTORS_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x) => typeof x === 'number') : []
  } catch { return [] }
}

// Cartões de terminal colapsados: um cartão colapsado vira uma linha só. Chave
// própria pelo mesmo motivo das outras — ids de projeto, grupo e setor são
// independentes entre si.
const COLLAPSED_CARDS_KEY = 'claudinei:collapsedCards'
const loadCollapsedCards = (): number[] => {
  try {
    const v = JSON.parse(localStorage.getItem(COLLAPSED_CARDS_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x) => typeof x === 'number') : []
  } catch { return [] }
}

// Filtro "somente ativos" (estado de VISÃO, como o de grupos colapsados): esconde
// terminais e grupos sem agente de pé. Não toca em nada no servidor.
/**
 * O pulso de sonar de quem espera por você.
 *
 * O véu âmbar sozinho era discreto demais: com meia dúzia de terminais na lista,
 * um contorno fino não chama ninguém. São DOIS anéis defasados — com um só, o
 * pulso teria um intervalo morto no meio de cada ciclo.
 *
 * Vive no cartão, e sobe para o grupo (e do grupo para o setor) quando o que
 * espera está escondido dentro de um contêiner fechado: o chamado tem que aparecer
 * onde alguém está olhando.
 */
/**
 * Os traços de profundidade. As pontas do trecho ficam arredondadas — é o que faz
 * o traço ler como um colchete que abre e fecha, em vez de um corte de linha
 * infinita.
 */
const RailGuides = ({ guides }: { guides: RailGuide[] }) => (
  <span className="rail-guide" aria-hidden="true">
    {guides.map((g, i) => (
      <i key={i} className={`${g.start ? 'is-start' : ''} ${g.end ? 'is-end' : ''}`}
         style={{ ['--c' as string]: g.color }} />
    ))}
  </span>
)

/**
 * O nome de quem está em foco na régua, para quem navega pelo teclado: na largura dela
 * só cabem rosto e ícone, e a dica do navegador pede o mouse. Ao lado da linha e fora do
 * fluxo, sem empurrar nada. O leitor de tela já tem o mesmo texto no nome da linha.
 */
function RailTip() {
  const here = useRef<HTMLSpanElement>(null)
  const [tip, show] = useState<{ name: string; rest: string; top: number; left: number } | null>(null)
  useEffect(() => {
    const rail = here.current!.parentElement!
    const update = () => {
      const row = document.activeElement?.closest<HTMLElement>('.rail-row')
      if (!row || !rail.contains(row) || !row.matches(':focus-visible')) return show(null)
      const r = row.getBoundingClientRect(), name = row.dataset.name ?? row.title
      show({ name, rest: row.getAttribute('aria-label')!.slice(name.length + 3), top: r.top + r.height / 2, left: r.right + 4 })
    }
    const hide = () => show(null)
    rail.addEventListener('focusin', update)
    rail.addEventListener('focusout', hide)
    rail.addEventListener('scroll', update)
    return () => { rail.removeEventListener('focusin', update); rail.removeEventListener('focusout', hide); rail.removeEventListener('scroll', update) }
  }, [])
  return <><span ref={here} hidden />{tip && createPortal(
    <div className="rail-tip" aria-hidden="true" style={{ top: tip.top, left: tip.left }}><strong>{tip.name}</strong>{tip.rest && <span>{tip.rest}</span>}</div>, document.body)}</>
}

const Sonar = () => <span className="sonar" aria-hidden="true"><i /><i /></span>

const ACTIVE_ONLY_KEY = 'claudinei:activeOnly'
const loadActiveOnly = (): boolean => {
  try { return localStorage.getItem(ACTIVE_ONLY_KEY) === '1' } catch { return false }
}
// "Só fixados". A chave guarda o nome antigo ("favoritos") para não perder a
// escolha de quem já a tinha ligado.
const FAVORITES_ONLY_KEY = 'claudinei:favoritesOnly'
const loadFavoritesOnly = (): boolean => {
  try { return localStorage.getItem(FAVORITES_ONLY_KEY) === '1' } catch { return false }
}

// Seções da triagem recolhidas (estado de VISÃO). Adiados e Assentados nascem
// recolhidos: guardam o que o operador tirou da frente.
type TriageSection = 'pinned' | 'snoozed' | 'settled'
// As que recolhem: as da triagem e `rest`, a árvore com os demais.
type Section = TriageSection | 'rest'
const SECTIONS: readonly Section[] = ['pinned', 'rest', 'snoozed', 'settled']
const SECTION_LABEL = { pinned: 'sidebar.sectionPinned', rest: 'sidebar.sectionRest', snoozed: 'sidebar.sectionSnoozed', settled: 'sidebar.sectionSettled' } as const
const COLLAPSED_TRIAGE_KEY = 'claudinei:collapsedTriage'
const loadCollapsedTriage = (): Section[] => {
  const byDefault: Section[] = ['snoozed', 'settled']
  try {
    const raw = localStorage.getItem(COLLAPSED_TRIAGE_KEY)
    if (raw === null) return byDefault
    const v = JSON.parse(raw)
    return Array.isArray(v) ? v.filter((x): x is Section => SECTIONS.includes(x)) : byDefault
  } catch { return byDefault }
}

// O maior atraso que o setTimeout aceita (~24,8 dias); acima disso ele dispara já.
const MAX_TIMER_MS = 2 ** 31 - 1


// O que está sendo arrastado (card de terminal, cabeçalho de grupo ou de setor)
// na árvore, ou um cartão dos Fixados (`pinned`), que só se solta nos Fixados.
type TreeDrag = { kind: 'project' | 'group' | 'sector'; id: number }
type Drag = TreeDrag | { kind: 'pinned'; id: number }
const DRAG_PREFIX = { project: 'p', group: 'g', sector: 's' } as const
const dragKeyOf = (d: TreeDrag) => `${DRAG_PREFIX[d.kind]}-${d.id}`
// Onde vai cair: uma linha antes ou depois da entrada, ou a caixa dela. `root` é a lista toda.
type Spot = { key: string; side: Side }

// A lateral não usa os contadores de contexto. Reutilize a referência
// anterior só se os demais campos da sessão não mudaram.
export function sidebarSessions() {
  let input: Record<string, SessionInfo> | undefined
  let output: Record<string, SessionInfo> = {}
  return (sessions: Record<string, SessionInfo>) => {
    if (sessions === input) return output
    input = sessions
    const ids = Object.keys(sessions)
    if (ids.length !== Object.keys(output).length || ids.some(id => {
      const a = sessions[id], b = output[id]
      if (!b || a === b) return !b
      const fields = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof SessionInfo)[])
      fields.delete('contextTokens')
      fields.delete('contextWindow')
      fields.delete('activeAt')
      for (const field of fields) if (a[field] !== b[field]) return true
      return false
    })) output = sessions
    return output
  }
}

// Só o contador que mudou precisa redesenhar. Os grupos e setores somam
// apenas as sessões dos projetos que passaram pelos filtros.
function UnreadBadge({ ids, rail }: { ids: string[]; rail?: boolean }) {
  const count = useStore(s => ids.reduce((n, id) => n + (s.unread[id] ?? 0), 0))
  if (!count) return null
  return <span className={rail ? 'rail-badge' : 'badge'}>{rail && count > 99 ? '99+' : count}</span>
}

export function Sidebar() {
  const selectSessions = useMemo(sidebarSessions, [])
  const { t, i18n } = useTranslation()
  const { projects, sessions, activeLocalId, view, engines, groups, sectors, schedules, openSession, openDashboard, openBoard, openTasks, setProjects, setGroups, setSectors } = useStore(useShallow((s) => ({ projects: s.projects, sessions: selectSessions(s.sessions), activeLocalId: focusedId(s), view: s.view, engines: s.engines, groups: s.groups, sectors: s.sectors, schedules: s.schedules, openSession: s.openSession, openDashboard: s.openDashboard, openBoard: s.openBoard, openTasks: s.openTasks, setProjects: s.setProjects, setGroups: s.setGroups, setSectors: s.setSectors })))
  // Ícone da engine da sessão (badge ao lado do status) — distingue 1 Claude + 1
  // Codex no mesmo projeto. Não é um hook: `engines` já veio do useStore() acima
  // (subscrito), então isto é só uma busca simples, segura dentro do .map de cards.
  const tabs=useStore(s=>s.tabs)
  const engineOf = (s: SessionInfo | undefined) =>
    (s ? engines.find((e) => e.id === s.engine) : undefined) ?? engines.find((e) => e.id === 'claude') ?? engines[0]
  const openTerminal = useStore((s) => s.openTerminal)
  const me = useStore((s) => s.me)
  // Conveniência de UI: sem auth (me nulo) libera tudo. A autorização real
  // acontece no backend — isto NÃO é uma fronteira de segurança.
  const isAdmin = !me || me.isAdmin !== false
  const [across,searchAcross]=useState(false)
  const [showNew, setShowNew] = useState(false)
  const [startFor, setStartFor] = useState<Project | null>(null)
  const [menuFor, setMenuFor] = useState<{ p: Project; x: number; y: number } | null>(null)
  const resumeModel=useResumeModel()
  const [reviveFor, setReviveFor] = useState<{ s: SessionInfo; x: number; y: number } | null>(null)
  const [showInfo, setShowInfo] = useState(false)
  const [showAppearance, setShowAppearance] = useState(false)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [over, setOver] = useState<Spot | null>(null)
  // O `dragover` repete várias vezes por segundo; só uma posição nova pinta a lateral.
  const mark = (next: Spot | null) => setOver((cur) => (cur?.key === next?.key && cur?.side === next?.side ? cur : next))
  const [collapsed, setCollapsed] = useState<number[]>(loadCollapsed)
  const [collapsedSectors, setCollapsedSectors] = useState<number[]>(loadCollapsedSectors)
  const [collapsedCards, setCollapsedCards] = useState<number[]>(loadCollapsedCards)
  // Editor de contêiner (grupo OU setor): mesma anatomia, um discriminador só.
  const [groupMenuFor, setGroupMenuFor] = useState<{ kind: 'group' | 'sector'; id: number; name: string; x: number; y: number } | null>(null)
  const [groupRename, setGroupRename] = useState('')
  const [groupIcon, setGroupIcon] = useState('🗂️')
  const [groupError, setGroupError] = useState('')
  const [groupColor, setGroupColor] = useState('#7c5cff')
  const [showGroupEmoji, setShowGroupEmoji] = useState(false)
  const [activeOnly, setActiveOnly] = useState(loadActiveOnly)
  const [favoritesOnly, setFavoritesOnly] = useState(loadFavoritesOnly)
  // Busca pelo nome: estado TRANSITÓRIO, de propósito fora do localStorage. Uma
  // busca esquecida que voltasse no próximo carregamento faria a lista parecer
  // vazia sem motivo aparente.
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const [scratchDraft, setScratchDraft] = useState<Pick<Project, 'name' | 'icon' | 'color'> | null>(null)
  const [pendingFavoriteIds, setPendingFavoriteIds] = useState<number[]>([])
  const mascot = useStore(s => s.appearance.mascot)
  const railMode = useStore((s) => s.railMode)
  const surface = useRef<HTMLCanvasElement>(null)
  const [useCanvas, setUseCanvas] = useState(() =>
    typeof Path2D !== 'undefined' && !!Path2D.prototype.roundRect && typeof ResizeObserver !== 'undefined' &&
    typeof IntersectionObserver !== 'undefined' && typeof DOMMatrixReadOnly !== 'undefined' && !!Element.prototype.animate)
  useLayoutEffect(() => {
    const canvas = surface.current
    if (!canvas || !useCanvas) return
    try {
      return installSidebarCanvas(canvas.parentElement!, canvas, () => setUseCanvas(false))
    } catch {
      setUseCanvas(false)
    }
  }, [railMode, useCanvas])
  const toggleRail = useStore((s) => s.toggleRail)
  const triage = useStore((s) => s.triage)
  const setTriageItem = useStore((s) => s.setTriageItem)
  const [collapsedTriage, setCollapsedTriage] = useState<Section[]>(loadCollapsedTriage)
  // Bate quando o relógio dos adiados dispara (ver o efeito abaixo).
  const [clock, setClock] = useState(0)
  const toggleActiveOnly = () => {
    setActiveOnly((cur) => {
      try { localStorage.setItem(ACTIVE_ONLY_KEY, cur ? '0' : '1') } catch { /* só não persiste */ }
      return !cur
    })
  }
  const toggleFavoritesOnly = () => {
    setFavoritesOnly((cur) => {
      try { localStorage.setItem(FAVORITES_ONLY_KEY, cur ? '0' : '1') } catch { /* só não persiste */ }
      return !cur
    })
  }
  /**
   * A ⭐ fixa e desafixa, para o usuário logado (triagem), pela mesma porta do
   * menu: muda na hora, entra no desfazer, e se o servidor recusar volta e o aviso
   * aparece (no canto do `UndoToast`, o mesmo do desfazer). A estrela fica
   * desabilitada enquanto o pedido não volta.
   */
  const togglePin = async (p: Project) => {
    const pinned = !useStore.getState().triage[p.id]?.pinned
    setPendingFavoriteIds((ids) => [...ids, p.id])
    try {
      // Fixar não marca como lido: não há o que mandar pelo WebSocket.
      await applyTriage(p.id, { pinned }, t(pinned ? 'triage.didPin' : 'triage.didUnpin', { name: p.name }), null)
    } finally {
      setPendingFavoriteIds((ids) => ids.filter((id) => id !== p.id))
    }
  }

  const toggleTriageSection = (id: Section) => {
    setCollapsedTriage((cur) => {
      const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]
      try { localStorage.setItem(COLLAPSED_TRIAGE_KEY, JSON.stringify(next)) } catch { /* só não persiste */ }
      return next
    })
  }

  /**
   * O relógio dos adiados: UM setTimeout para o próximo vencimento, rearmado
   * quando a triagem muda — nada de intervalo batendo à toa. Ao vencer, o
   * `snoozedUntil` sai do store (o servidor já lê o vencido como não adiado), e
   * com isso a lateral e a faixa Trabalhando releem a triagem. O `clock` rearma
   * quando o disparo veio antes do vencimento (atraso maior que o do setTimeout).
   */
  useEffect(() => {
    const at = nextExpiry(triage, Date.now())
    if (at === null) return
    const id = setTimeout(() => {
      const now = Date.now()
      for (const item of Object.values(useStore.getState().triage)) {
        if (item.snoozedUntil !== null && Date.parse(item.snoozedUntil) <= now) setTriageItem({ ...item, snoozedUntil: null })
      }
      setClock((c) => c + 1)
    }, Math.min(at - Date.now(), MAX_TIMER_MS))
    return () => clearTimeout(id)
  }, [triage, clock, setTriageItem])

  /**
   * Terminal temporário: abre a escolha de engine/modelo com um RASCUNHO, sem criar
   * nada. Só ao iniciar a sessão o servidor reserva a pasta em ~/.claudinei/scratch
   * e cria o terminal — cancelar não deixa terminal nem pasta para trás.
   */
  const openScratch = () => {
    const now = new Date()
    const when = `${now.toLocaleDateString(i18n.language, { day: '2-digit', month: '2-digit' })} ${now.toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' })}`
    setScratchDraft({ name: t('sidebar.scratchName', { when }), icon: '🧪', color: '#7c5cff' })
  }

  // O terminal temporário nasce com o motor escolhido no modal como a sua lista.
  const createScratch = async (name: string, engineId: string): Promise<Project> => {
    let created: Project
    try {
      created = await createScratchProject({ name, engines: [engineId] })
    } catch (err) {
      throw new Error(t('sidebar.scratchError', { message: (err as Error).message }))
    }
    try {
      setProjects(await fetchProjects())
    } catch {
      // O terminal existe no servidor; sem a lista nova, ao menos ele entra nesta.
      setProjects([...useStore.getState().projects, created])
    }
    // Uma busca ligada esconderia o terminal que acabou de nascer.
    setQuery('')
    return created
  }

  // A sessão principal e as bolinhas compartilham a prioridade de engineSession.
  // Sem sessão viva, vale a parada mais recente de um motor da lista do terminal.
  const byProject = useMemo(() => {
    const map = new Map<number, Record<string, SessionInfo>>()
    for (const s of Object.values(sessions)) {
      if (!map.has(s.projectId)) map.set(s.projectId, {})
      map.get(s.projectId)![s.localId] = s
    }
    return map
  }, [sessions])
  const projectSessions = (p: Project) => byProject.get(p.id) ?? {}
  const idsOf = (p: Project) => Object.keys(projectSessions(p))
  const sessionOf = (p: Project): SessionInfo | undefined => primarySessionOf(p.id, projectSessions(p), listedOf(p))

  // Árvore na ordem visual (setores, grupos e soltos pelo sortOrder unificado).
  const entries: Entry[] = buildEntries(projects, groups, sectors)

  // A busca só vale com o campo à vista: na régua ela esconderia terminais sem que
  // nada na tela dissesse por quê.
  const searching = !railMode && query.trim() !== ''
  const filtering = activeOnly || favoritesOnly || searching
  // Só a VISÃO é filtrada: a ordem nova sai sempre de `entries`, completo, porque
  // applySidebarOrder (backend) renumera as entradas RECEBIDAS a partir do zero e as que
  // faltassem colidiriam. Assim dá para arrastar com um filtro ligado.
  const visibleEntries = filtering ? filterEntries(entries, sessions, activeOnly, favoritesOnly, searching ? query : '', (id) => !!triage[id]?.pinned) : entries
  // As seções dependem só da triagem e da hora, nunca do status das sessões: um
  // cartão só muda de seção por ação do operador, por um adiamento que vence ou
  // por um assentado que o servidor acorda. A hora é lida a cada render; o relógio
  // acima garante um render quando um adiamento vence.
  const now = Date.now()
  const sections = splitSections(visibleEntries, triage, now)

  const toggleGroup = (id: number) => {
    setCollapsed((cur) => {
      const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]
      try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next)) } catch { /* só não persiste */ }
      return next
    })
  }

  const toggleSector = (id: number) => {
    setCollapsedSectors((cur) => {
      const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]
      try { localStorage.setItem(COLLAPSED_SECTORS_KEY, JSON.stringify(next)) } catch { /* só não persiste */ }
      return next
    })
  }

  const toggleCard = (id: number) => {
    setCollapsedCards((cur) => {
      const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]
      try { localStorage.setItem(COLLAPSED_CARDS_KEY, JSON.stringify(next)) } catch { /* só não persiste */ }
      return next
    })
  }

  /**
   * Recolher/expandir age nos TRÊS níveis de uma vez — setores, grupos e cartões.
   * Meio-termo (recolher só os grupos) deixaria a tela num estado que o operador
   * não pediu e teria de desfazer à mão. Um botão só: recolhe, e com tudo recolhido expande.
   */
  const allFolded = projects.length > 0 && projects.every((p) => collapsedCards.includes(p.id))
    && groups.every((g) => collapsed.includes(g.id)) && sectors.every((x) => collapsedSectors.includes(x.id))
  const collapseAll = (collapse: boolean) => {
    const persist = (key: string, value: number[]) => {
      try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* só não persiste */ }
      return value
    }
    setCollapsed(persist(COLLAPSED_KEY, collapse ? groups.map((g) => g.id) : []))
    setCollapsedSectors(persist(COLLAPSED_SECTORS_KEY, collapse ? sectors.map((x) => x.id) : []))
    setCollapsedCards(persist(COLLAPSED_CARDS_KEY, collapse ? projects.map((p) => p.id) : []))
  }

  const refetchAll = async () => {
    setProjects(await fetchProjects())
    setGroups(await fetchGroups())
    setSectors(await fetchSectors())
  }

  const clearDrag = () => { setDrag(null); setOver(null) }
  // Só o arraste da árvore vale na árvore: um cartão dos Fixados não é solto nela.
  const treeDrag: TreeDrag | null = drag !== null && drag.kind !== 'pinned' ? drag : null
  const dropMark = (key: string) => (over?.key === key ? `drop-${over.side}` : '')

  // Persiste a nova ordem/estrutura completa e sincroniza o store com a resposta.
  // A estrutura enviada É o pertencimento: o backend deriva setor/grupo dela.
  const toApi = (e: Entry): SidebarEntry =>
    e.kind === 'sector'
      ? { kind: 'sector', id: e.s.id, children: e.children.map(toApi) as Extract<SidebarEntry, { kind: 'sector' }>['children'] }
      : e.kind === 'group'
        ? { kind: 'group', id: e.g.id, children: e.items.map((p) => p.id) }
        : { kind: 'project', id: e.p.id }

  const applyOrder = async (next: Entry[]) => {
    const order = next.map(toApi)
    if (JSON.stringify(order) === JSON.stringify(entries.map(toApi))) return
    try {
      const res = await putSidebarOrder(order)
      setProjects(res.projects)
      setGroups(res.groups)
      setSectors(res.sectors)
    } catch {
      // fallback: ressincroniza do servidor; se ATÉ o refetch falhar (rede fora),
      // só loga — deixar estourar viraria unhandled rejection nos handlers `void`.
      try { await refetchAll() } catch (err) { console.error('[sidebar] refetch após falha de ordenação falhou', err) }
    }
  }

  /**
   * O lugar sob o cursor. Meia altura para cada lado; no cabeçalho de quem pode receber
   * por dentro, o terço de cima é antes e o resto é dentro (fechado, o terço de baixo é
   * depois). `undefined` é o vão entre duas entradas, onde vale a última marca: sem isso,
   * ela piscaria entre a linha e a caixa do contêiner a cada vizinho.
   */
  const spotAt = (e: React.DragEvent): Spot | null | undefined => {
    const at = e.target as Element
    const under = at.closest<HTMLElement>('[data-entry]')
    if (!treeDrag || !under) return undefined
    const anchor = dropAnchor(entries, dragKeyOf(treeDrag), under.dataset.entry!)
    if (!anchor) return null
    const [header, body] = under.children
    if (anchor.holds && !header.contains(at) && body?.querySelector('[data-entry]')) return undefined
    const { top, height } = (anchor.holds ? header : under.closest(`[data-entry="${anchor.key}"]`)!).getBoundingClientRect()
    const y = (e.clientY - top) / height
    if (!anchor.holds) return { key: anchor.key, side: y < .5 ? 'before' : 'after' }
    return { key: anchor.key, side: y < 1 / 3 ? 'before' : !body && y > 2 / 3 ? 'after' : 'inside' }
  }

  // A árvore inteira é recalculada em sidebarEntries — aqui só resta persistir o resultado.
  const dropAt = async (spot: Spot | null) => {
    const d = treeDrag
    clearDrag()
    if (d && spot) await applyOrder(placeEntry(entries, dragKeyOf(d), spot.key, spot.side))
  }

  // Solta um fixado sobre outro: a nova ordem dos Fixados, gravada para este usuário. A
  // conta é na lista inteira, como na árvore: o filtro só esconde.
  const dropPinned = (targetId: number) => {
    const d = drag
    clearDrag()
    if (d?.kind !== 'pinned') return
    const ids = splitSections(entries, triage, now).pinned.map((p) => p.id)
    const next = movePinned(ids, d.id, targetId)
    if (next !== ids) void reorderPins(next)
  }

  /**
   * O que o ⏱ do cartão precisa dizer: quantos agendamentos ATIVOS o terminal tem
   * (pausado não age, então não conta), quando é o próximo e se algum vem falhando
   * seguido — cron quebrado que ninguém percebe é o modo clássico de falhar aqui.
   */
  const schedulesOf = (projectId: number) => {
    const active = schedules.filter((s) => s.projectId === projectId && s.enabled)
    if (active.length === 0) return null
    const next = active
      .map((s) => s.nextRunAt)
      .filter((d): d is string => !!d)
      .sort()[0]
    // Uma falha isolada pode ser um tropeço da vez; duas seguidas é o agendamento quebrado.
    return { count: active.length, next, failing: active.some((s) => s.consecutiveFailures >= 2) }
  }

  /** "volta às 15:00" hoje; "volta seg. 9:00" em outro dia (adiar vai no máximo até segunda). */
  const snoozeLabel = (until: string) => {
    const at = new Date(until)
    const time = at.toLocaleTimeString(i18n.language, { hour: 'numeric', minute: '2-digit' })
    return at.toDateString() === new Date(now).toDateString()
      ? t('sidebar.snoozedBackAt', { time })
      : t('sidebar.snoozedBackOn', { day: at.toLocaleDateString(i18n.language, { weekday: 'short' }), time })
  }

  /**
   * O cartão de terminal, o MESMO nas seções e na árvore (`key={p.id}`). Na árvore
   * arrasta pela ordem global; nos Fixados, pela ordem do usuário, e só entre os
   * Fixados (nenhum dos dois lados aceita o arraste do outro). Em Adiados e
   * Assentados não arrasta.
   */
  const renderCard = (p: Project, where: 'tree' | TriageSection = 'tree') => {
    const inTree = where === 'tree'
    const inPinned = where === 'pinned'
    const s = sessionOf(p)
    const live = liveSessionsOf(p.id, projectSessions(p))
    // Qualquer aba do terminal: com três abertas, a da tela nem sempre é a principal.
    const active = !!activeLocalId && sessions[activeLocalId]?.projectId === p.id && (view === 'chat' || view === 'terminal')
    const canOpen = !!s && s.status !== 'stopped' && s.status !== 'dead'
    const revivable = !!s && (s.status === 'stopped' || s.status === 'dead')
    // Qualquer engine viva esperando acende o chamado: olhar só a sessão principal
    // perderia o caso, porque in_terminal+waiting perde de working na prioridade.
    const waiting = live.some(isWaitingForYou)
    const isCollapsed = collapsedCards.includes(p.id)
    const backgroundCount = isCollapsed ? live.reduce((total, session) => {
      if (displayStatusKey(session) !== 'background') return total
      for (const task of session.backgroundTasks ?? []) if (!task.ambient) total++
      return total
    }, 0) : 0
    const key = `p-${p.id}`
    const pinned = !!triage[p.id]?.pinned
    const snoozedUntil = triageStateOf(triage[p.id], now) === 'snoozed' ? triage[p.id]!.snoozedUntil : null

    /**
     * Iniciar/reviver é a ÚNICA ação de um cartão sem sessão viva. Ela morava na
     * linha de status, que o modo compacto esconde — então precisa acompanhar o
     * cartão quando ele encolhe, e não ser recriada em dois lugares.
     */
    const playButton = revivable ? (
      <button className="term-card__action term-card__action--play" title={t('sidebar.revive')}
              onClick={(e) => {
                e.stopPropagation()
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                setReviveFor({ s: s!, x: r.left, y: r.bottom + 4 })
              }}>
        <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 4.5v15a1 1 0 0 0 1.52.86l12.2-7.5a1 1 0 0 0 0-1.72L7.52 3.64A1 1 0 0 0 6 4.5Z" /></svg>
      </button>
    ) : !s ? (
      <button className="term-card__action term-card__action--play" title={t('sidebar.startSession')}
              onClick={(e) => { e.stopPropagation(); setStartFor(p) }}>
        <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 4.5v15a1 1 0 0 0 1.52.86l12.2-7.5a1 1 0 0 0 0-1.72L7.52 3.64A1 1 0 0 0 6 4.5Z" /></svg>
      </button>
    ) : null
    return (
      <div
        key={p.id}
        data-testid="term-card"
        className={[
          'term-card',
          isCollapsed ? 'collapsed' : '',
          waiting ? 'waiting' : '',
          active ? 'active' : '',
          (drag?.kind === 'project' || drag?.kind === 'pinned') && drag.id === p.id ? 'dragging' : '',
          dropMark(key),
        ].filter(Boolean).join(' ')}
        data-entry={inTree ? key : undefined}
        style={{ ['--term-color' as string]: p.color }}
        draggable={inTree ? isAdmin : inPinned}
        onDragStart={inTree ? () => setDrag({ kind: 'project', id: p.id })
          : inPinned ? () => setDrag({ kind: 'pinned', id: p.id }) : undefined}
        // Sem preventDefault o navegador recusa o drop: é assim que cada lado
        // ignora o arraste do outro. Quem recebe na árvore é o `term-tree`.
        onDragOver={inPinned ? (e) => {
          if (drag?.kind !== 'pinned') return
          e.preventDefault()
          const at = (id: number) => sections.pinned.findIndex((x) => x.id === id)
          mark(drag.id === p.id ? null : { key, side: at(drag.id) < at(p.id) ? 'after' : 'before' })
        } : undefined}
        onDragEnd={inTree || inPinned ? clearDrag : undefined}
        onDrop={inPinned ? (e) => { e.preventDefault(); dropPinned(p.id) } : undefined}
        onClick={() => {
          if (!s || !canOpen) return
          if (s.status === 'in_terminal') openTerminal(s.localId)
          else openSession(s.localId)
        }}
      >
        {waiting && <Sonar />}
        <div className="term-card__title">
          <AgentFace canvas={useCanvas} projectId={p.id} mascot={mascotFor(mascot, p.id)} state={faceStateOf(s)} size={20}
                     title={s ? t(`status.${displayStatusKey(s)}` as 'status.in_terminal') : t('sidebar.noSession')} />
          <Icon className="term-card__icon" value={p.icon} size={15} />
          <span className="term-card__name" title={p.name} data-nav="" {...pressable} aria-disabled={!canOpen || undefined}
                aria-current={active ? 'page' : undefined}
                aria-label={`${p.name} · ${s ? t(`status.${displayStatusKey(s)}` as 'status.in_terminal') : t('sidebar.noSession')}`}>{p.name}</span>
          {/* Colapsado, a bolinha sobe para a linha do nome: o modo compacto não
              pode virar um jeito de perder o aviso de "esperando você". */}
          {isCollapsed && live.length > 1 && (
            <span className="term-card__dots">
              {live.map((ls) => (
                <span key={ls.localId} className={dotClassOf(ls)}
                      title={`${withSibling(engineOf(ls)?.label??ls.engine,tabs[p.id],ls.engine,ls.tabId)} · ${t(`status.${displayStatusKey(ls)}` as 'status.in_terminal')}`} />
              ))}
            </span>
          )}
          {backgroundCount > 0 && (
            <span className="term-card__background" role="img"
                  aria-label={t('chat.backgroundProcesses', { count: backgroundCount })}
                  title={t('chat.backgroundProcesses', { count: backgroundCount })}>
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                <circle cx="8" cy="8" r="6.25" /><path d="M8 4.5V8l2.5 1.5" />
              </svg>
              {backgroundCount}
            </span>
          )}
          {isCollapsed && playButton}
          <InterruptedCardMarker projectId={p.id} />
          <TaskResultCardMarker projectId={p.id} />
          {/* Colapsado não há linha de status: o selo do goal e a marca do limite
              sobem para cá, encolhendo antes do nome. */}
          {isCollapsed && <GoalCardMarker projectId={p.id} />}
          {isCollapsed && <UsageLimitCardMarker projectId={p.id} />}
          {(() => {
            const sch = schedulesOf(p.id)
            if (!sch) return null
            return (
              <span
                data-testid="schedule-badge"
                className={`term-card__sched ${sch.failing ? 'failing' : ''}`}
                title={[
                  t('sidebar.scheduleCount', { count: sch.count }),
                  sch.next ? t('sidebar.scheduleNext', { when: new Date(sch.next).toLocaleString() }) : '',
                  sch.failing ? t('sidebar.scheduleFailing') : '',
                ].filter(Boolean).join(' · ')}
              >
                ⏱{sch.count > 1 ? sch.count : ''}
              </span>
            )
          })()}
          <UnreadBadge ids={idsOf(p)} />
          <button className={`term-card__action term-card__favorite ${pinned ? 'is-favorite' : ''}`}
                  type="button" disabled={pendingFavoriteIds.includes(p.id)} aria-pressed={pinned}
                  aria-label={t(pinned ? 'sidebar.unpin' : 'sidebar.pin', { name: p.name })}
                  title={t(pinned ? 'sidebar.unpin' : 'sidebar.pin', { name: p.name })}
                  onClick={(e) => { e.stopPropagation(); void togglePin(p) }}>
            <StarIcon size={15} filled={pinned} />
          </button>
          <button className="term-card__action term-card__action--reveal term-card__caret"
                  title={isCollapsed ? t('sidebar.expandCard') : t('sidebar.collapseCard')}
                  onClick={(e) => { e.stopPropagation(); toggleCard(p.id) }}>
            {isCollapsed ? '⌄' : '⌃'}
          </button>
          {isAdmin && (
            <button className="term-card__action term-card__action--reveal term-card__gear" title={t('sidebar.options')}
                    onClick={(e) => {
                      e.stopPropagation()
                      const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                      setMenuFor({
                        p,
                        x: r.left,
                        y: r.bottom + 4,
                      })
                    }}>
              <MoreIcon size={13} />
            </button>
          )}
        </div>
        {!isCollapsed && <div className="term-card__status">
          {s ? (
            <>
              {/* Uma bolinha por engine VIVA (Claude + Codex + Kimi juntos aparecem
                  todas); com uma só, é exatamente a bolinha de sempre. O texto e o
                  ícone ao lado seguem descrevendo a sessão principal. */}
              {/* Duas engines vivas são dois estados, e um rosto só não dá conta:
                  aí as bolinhas voltam. Com uma só, elas repetiriam o rosto. */}
              {live.length > 1 && (
                <span className="term-card__dots">
                  {live.map((ls) => (
                    <span
                      key={ls.localId}
                      className={dotClassOf(ls)}
                      title={`${withSibling(engineOf(ls)?.label??ls.engine,tabs[p.id],ls.engine,ls.tabId)} · ${t(`status.${displayStatusKey(ls)}` as 'status.in_terminal')}`}
                    />
                  ))}
                </span>
              )}
              {engineOf(s) && (
                <EngineIcon className="engine-badge" title={engineOf(s)!.label} icon={engineOf(s)!.icon} />
              )}
              <span className="term-card__status-text">{siblingName(tabs[p.id],s.engine,s.tabId) && siblingName(tabs[p.id],s.engine,s.tabId)+" · "}{t(`status.${displayStatusKey(s)}` as 'status.in_terminal')}</span>
            </>
          ) : (
            <><span className="status-dot status-none" /><span className="term-card__status-text">{t('sidebar.noSession')}</span></>
          )}
          {/* Goal do terminal ("🎯 n/20") e limite de uso ("limite até 15:00"):
              aqui cabem inteiros; quem trunca primeiro é o texto do status. Na
              linha do nome, o selo espremia o nome do projeto até sumir (D1). */}
          <GoalCardMarker projectId={p.id} inStatus />
          <UsageLimitCardMarker projectId={p.id} inStatus />
          {playButton}
        </div>}
        {snoozedUntil && <div className="term-card__snooze">{snoozeLabel(snoozedUntil)}</div>}
      </div>
    )
  }

  /** Algum destes terminais espera por você? (usado pelos cabeçalhos fechados) */
  const anyWaiting = (list: Project[]) =>
    list.some((p) => liveSessionsOf(p.id, projectSessions(p)).some(isWaitingForYou))

  const renderGroup = (g: Group, items: Project[]) => {
    // Grupo vazio só aparece pra admin (é quem pode arrastar algo pra dentro).
    if (items.length === 0 && !isAdmin) return null
    // Buscando, o fechado abre: o resultado não pode ficar escondido num grupo
    // recolhido. Só a visão muda — o que está salvo volta ao limpar a busca.
    const isCollapsed = !searching && collapsed.includes(g.id)
    const key = `g-${g.id}`
    // Com filtros ligados, `items` só tem os terminais visíveis — o total real
    // vem do store. O contador vira "3/8" para não parecer que sumiram do grupo.
    // Vale também para quem foi para Fixados, Adiados ou Assentados.
    const total = projects.filter((p) => p.groupId === g.id).length
    return (
      <div
        key={key}
        data-testid="term-group"
        style={{ ['--group-color' as string]: g.color ?? 'var(--glass-border)' }}
        className={[
          'term-group',
          drag?.kind === 'group' && drag.id === g.id ? 'dragging' : '',
          dropMark(key),
        ].filter(Boolean).join(' ')}
        data-entry={key}
      >
        <div
          // Fechado, o cabeçalho herda o chamado dos filhos escondidos — aberto não,
          // que aí o próprio cartão já grita e dobrar o sinal só faria ruído.
          className={`term-group__header ${isCollapsed && anyWaiting(items) ? 'waiting' : ''}`}
          draggable={isAdmin}
          onDragStart={() => setDrag({ kind: 'group', id: g.id })}
          onDragEnd={clearDrag}
          onClick={() => toggleGroup(g.id)}
        >
          {isCollapsed && anyWaiting(items) && <Sonar />}
          <svg className={`term-group__caret ${isCollapsed ? '' : 'open'}`} width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 4.5v15a1 1 0 0 0 1.52.86l12.2-7.5a1 1 0 0 0 0-1.72L9.52 3.64A1 1 0 0 0 8 4.5Z" /></svg>
          <Icon className="term-group__icon" value={g.icon ?? '🗂️'} size={14} />
          <span className="term-group__name" title={g.name} data-nav="" {...pressable} aria-expanded={!isCollapsed}>{g.name}</span>
          <span className="term-group__count">{filtering || items.length !== total ? `${items.length}/${total}` : total}</span>
          {/* Aberto, o contador já está no cartão de quem tem mensagem nova. */}
          {isCollapsed && <UnreadBadge ids={items.flatMap(idsOf)} />}
          {isCollapsed && (
            <span className="term-group__dots">
              {items.slice(0, 6).map((p) => {
                const s = sessionOf(p)
                return <span key={p.id} className={s ? dotClassOf(s) : 'status-dot status-none'} title={p.name} />
              })}
            </span>
          )}
          {isAdmin && (
            <button className="term-group__gear" title={t('sidebar.options')}
                    onClick={(e) => {
                      e.stopPropagation()
                      const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                      setGroupRename(g.name)
                      setGroupIcon(g.icon ?? '🗂️')
                      setGroupError('')
                      setGroupColor(g.color ?? '#7c5cff')
                      // clamp: o editor tem ~300px de altura e 235 de largura — não pode
                      // nascer estourando a borda de baixo/direita da janela
                      setGroupMenuFor({
                        kind: 'group', id: g.id, name: g.name,
                        x: Math.max(8, Math.min(r.left, window.innerWidth - 250)),
                        y: Math.max(8, Math.min(r.bottom + 4, window.innerHeight - 320)),
                      })
                    }}>
              <MoreIcon />
            </button>
          )}
        </div>
        {!isCollapsed && (
          <div className="term-group__body">
            {items.map((p) => renderCard(p))}
            {items.length === 0 && <div className="term-group__empty">{t('sidebar.groupEmpty')}</div>}
          </div>
        )}
      </div>
    )
  }

  /**
   * Setor: mesma anatomia do grupo, um nível acima — só que os filhos podem ser
   * grupos OU terminais, então o corpo delega de volta para `renderEntry`.
   */
  const renderSector = (sec: Group, children: Array<Extract<Entry, { kind: 'group' | 'project' }>>) => {
    if (children.length === 0 && !isAdmin) return null
    const isCollapsed = !searching && collapsedSectors.includes(sec.id)
    const key = `s-${sec.id}`
    const shown = children.flatMap(projectsOf)
    // O total conta TUDO que está no setor, inclusive dentro dos grupos dele — um
    // setor marcando 0/9 com nove terminais em grupos confundiria mais que ajudaria.
    const full = entries.find((e): e is Extract<Entry, { kind: 'sector' }> => e.kind === 'sector' && e.s.id === sec.id)
    const total = full ? projectsOf(full).length : shown.length
    return (
      <div
        key={key}
        data-testid="term-sector"
        style={{ ['--sector-color' as string]: sec.color ?? 'var(--glass-border)' }}
        className={[
          'term-sector',
          drag?.kind === 'sector' && drag.id === sec.id ? 'dragging' : '',
          dropMark(key),
        ].filter(Boolean).join(' ')}
        data-entry={key}
      >
        <div
          className={`term-sector__header ${isCollapsed && anyWaiting(shown) ? 'waiting' : ''}`}
          draggable={isAdmin}
          onDragStart={() => setDrag({ kind: 'sector', id: sec.id })}
          onDragEnd={clearDrag}
          onClick={() => toggleSector(sec.id)}
        >
          {isCollapsed && anyWaiting(shown) && <Sonar />}
          <svg className={`term-group__caret ${isCollapsed ? '' : 'open'}`} width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 4.5v15a1 1 0 0 0 1.52.86l12.2-7.5a1 1 0 0 0 0-1.72L9.52 3.64A1 1 0 0 0 8 4.5Z" /></svg>
          <Icon className="term-sector__icon" value={sec.icon ?? '🏢'} size={14} />
          <span className="term-sector__name" title={sec.name} data-nav="" {...pressable} aria-expanded={!isCollapsed}>{sec.name}</span>
          <span className="term-group__count">{filtering || shown.length !== total ? `${shown.length}/${total}` : total}</span>
          {isCollapsed && <UnreadBadge ids={shown.flatMap(idsOf)} />}
          {isCollapsed && (
            <span className="term-group__dots">
              {shown.slice(0, 6).map((p) => {
                const ps = sessionOf(p)
                return <span key={p.id} className={ps ? dotClassOf(ps) : 'status-dot status-none'} title={p.name} />
              })}
            </span>
          )}
          {isAdmin && (
            <button className="term-group__gear" title={t('sidebar.options')}
                    onClick={(e) => {
                      e.stopPropagation()
                      const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                      setGroupRename(sec.name)
                      setGroupIcon(sec.icon ?? '🏢')
                      setGroupError('')
                      setGroupColor(sec.color ?? '#58c4dc')
                      setGroupMenuFor({
                        kind: 'sector', id: sec.id, name: sec.name,
                        x: Math.max(8, Math.min(r.left, window.innerWidth - 250)),
                        y: Math.max(8, Math.min(r.bottom + 4, window.innerHeight - 320)),
                      })
                    }}>
              <MoreIcon />
            </button>
          )}
        </div>
        {!isCollapsed && (
          <div className="term-sector__body">
            {children.map(renderEntry)}
            {children.length === 0 && <div className="term-group__empty">{t('sidebar.sectorEmpty')}</div>}
          </div>
        )}
      </div>
    )
  }

  const renderEntry = (e: Entry) =>
    e.kind === 'sector' ? renderSector(e.s, e.children) : e.kind === 'group' ? renderGroup(e.g, e.items) : renderCard(e.p)

  /**
   * Fixados, os demais (a árvore), Adiados ou Assentados. Cada seção é um contêiner próprio, sempre
   * montado no mesmo lugar — vazia, só some da tela (`display: none`). Assim um
   * cartão que chega ou sai de uma seção não desloca os cartões das outras.
   * Buscando, a recolhida abre, como os grupos.
   */
  const renderSection = (id: Section, count: number, body: () => React.ReactNode, empty = count === 0) => {
    const isCollapsed = !searching && collapsedTriage.includes(id)
    return (
      <section data-testid={`triage-${id}`} className={`triage-section triage-section--${id}`}
               style={empty ? { display: 'none' } : undefined}>
        {/* Sem fixados, a árvore não é "o resto" de nada. */}
        <SectionHead label={t(id === 'rest' && sections.pinned.length === 0 ? 'sidebar.terminals' : SECTION_LABEL[id])}
                     count={count} open={!isCollapsed} toggle={() => toggleTriageSection(id)}
                     drop={id === 'rest' && treeDrag ? {
                       marked: over?.key === 'root' && over.side === 'before',
                       onDragOver: (e) => { e.preventDefault(); mark({ key: 'root', side: 'before' }) },
                       onDragLeave: () => mark(null),
                       onDrop: (e) => { e.preventDefault(); void dropAt({ key: 'root', side: 'before' }) },
                     } : undefined} />
        {!isCollapsed && body()}
      </section>
    )
  }
  const renderTriage = (id: TriageSection) =>
    renderSection(id, sections[id].length, () => <div className="triage-section__body">{sections[id].map((p) => renderCard(p, id))}</div>)

  /**
   * A RÉGUA: a barra inteira em 62px, com os estados e os ícones.
   *
   * A profundidade não cabe em recuo, então vira contagem de traços — um por
   * contêiner que envolve a linha, na cor do próprio contêiner (ver railRows). O
   * traço do ancestral do terminal ABERTO acende: é o que responde "onde eu estou"
   * sem um único rótulo na tela.
   */
  const renderRail = () => {
    const fechado = (k: string) => collapsed.includes(Number(k.slice(2))) && k.startsWith('g-')
      || collapsedSectors.includes(Number(k.slice(2))) && k.startsWith('s-')
    // Assentados e adiados ficam fora do trilho: a um clique de abrir a lateral larga.
    const linhas = railRows(sections.tree, fechado)
    const abertoEm = activeLocalId ? sessions[activeLocalId]?.projectId : undefined

    const linhaDoTerminal = (p: Project, key: string, guides: RailGuide[]) => {
      const live = liveSessionsOf(p.id, projectSessions(p))
      const principal = sessionOf(p)
      const esperando = live.some(isWaitingForYou)
      const aberto = abertoEm === p.id && (view === 'chat' || view === 'terminal')
      return (
        <div key={key} title={p.name} data-nav="" {...pressable}
             aria-label={[p.name, ...(principal ? [withSibling(engineOf(principal)?.label ?? principal.engine, tabs[p.id], principal.engine, principal.tabId),
               t(`status.${displayStatusKey(principal)}` as 'status.in_terminal')] : [t('sidebar.noSession')])].join(' · ')}
             aria-current={aberto ? 'page' : undefined}
             className={`rail-row ${aberto ? 'active' : ''}`}
             onClick={() => (principal ? openSession(principal.localId) : setStartFor(p))}>
          <RailGuides guides={guides} />
          <span className="rail-body">
            {esperando && <Sonar />}
            {/* Rosto e ícone viram UM objeto: lado a lado, em 62px, viravam dois
                borrões brigando por espaço. O ícone monta no canto do rosto —
                o estado continua sendo o que se lê primeiro, e a identidade do
                terminal vem grudada nele. */}
            <span className="rail-mark">
              <AgentFace canvas={useCanvas} projectId={p.id} mascot={mascotFor(mascot, p.id)} state={faceStateOf(principal)} size={22}
                         title={principal ? t(`status.${displayStatusKey(principal)}` as 'status.in_terminal') : undefined} />
              <Icon className="rail-ico" value={p.icon} size={12} />
            </span>
            <UnreadBadge ids={idsOf(p)} rail />
          </span>
        </div>
      )
    }

    return (
      <div className="rail" data-testid="rail" onKeyDown={arrowNav}>
        {/* Fixados no topo, depois os ícones da faixa Trabalhando, depois a árvore.
            O bloco dos Fixados fica montado mesmo vazio, como as seções largas. */}
        <div className="rail-pinned" data-testid="rail-pinned"
             style={sections.pinned.length === 0 ? { display: 'none' } : undefined}>
          {sections.pinned.map((p) => linhaDoTerminal(p, `p-${p.id}`, []))}
        </div>
        <WorkingRail />
        {linhas.map((l) => {
          if (l.kind !== 'project') {
            const c = l.group!
            return (
              <div key={l.key} className="rail-row" title={c.name} data-nav="" {...pressable} aria-label={c.name} aria-expanded={!l.collapsed}
                   onClick={() => (l.kind === 'sector' ? toggleSector(c.id) : toggleGroup(c.id))}>
                <RailGuides guides={l.guides} />
                <span className="rail-body">
                  <span className={`rail-chip ${l.collapsed ? 'closed' : ''}`}
                        style={{ ['--c' as string]: c.color ?? 'var(--accent)' }}>
                    <Icon value={c.icon ?? (l.kind === 'sector' ? '🏢' : '🗂️')} size={13} />
                  </span>
                </span>
              </div>
            )
          }
          return linhaDoTerminal(l.project!, l.key, l.guides)
        })}
        <RailTip />
      </div>
    )
  }

  return (
    <div className={`sidebar ${railMode ? 'rail-mode' : ''}`}>
      {useCanvas && <canvas className="sidebar-faces" aria-hidden="true" ref={surface} width={0} height={0} />}
      <div className="sidebar__top">
        <div className="sidebar__logo" onClick={openDashboard} title={t('sidebar.overview')} {...pressable}>
          <BrandMark /> <span className="sidebar__logo-text">Claudinei</span>
        </div>
        <div className="sidebar__top-actions">
          <button className="sidebar__icon-btn sidebar__rail-btn"
                  title={t(railMode ? 'sidebar.expandSidebar' : 'sidebar.collapseSidebar')}
                  onClick={toggleRail}>{railMode ? '»' : '«'}</button>
          <button className="sidebar__icon-btn" title={t('remote.settings') + ' · ' + t('appearance.title')}
                  aria-label={t('remote.settings') + ' · ' + t('appearance.title')} onClick={() => setShowAppearance(true)}><GearIcon size={14} /></button>
          <UserMenu />
          <LanguageSwitcher />
        </div>
      </div>

      {across&&<Suspense fallback={<Loading />}><TerminalSearch close={()=>searchAcross(false)}/></Suspense>}
      <DecisionShortcut list={!railMode} />
      <AwaySummary shortcut />
      {railMode ? renderRail() : (<>
      <div className="term-header">
        {/* Três blocos da altura do campo de busca, que fica logo abaixo: o que mostrar, recolher e criar. */}
        <div className="term-bar">
          <label className="term-chip" title={t('sidebar.activeOnlyHint')}>
            <input type="checkbox" checked={activeOnly} onChange={toggleActiveOnly} aria-label={t('sidebar.activeOnly')} />
            <span>{t('sidebar.filterActive')}</span>
          </label>
          <label className="term-chip term-chip--pinned" title={t('sidebar.pinnedOnlyHint')}>
            <input type="checkbox" checked={favoritesOnly} onChange={toggleFavoritesOnly} aria-label={t('sidebar.pinnedOnly')} />
            <StarIcon size={14} filled={favoritesOnly} /><span className="term-chip__text">{t('sidebar.sectionPinned')}</span>
          </label>
        </div>
        <button type="button" className="ghost term-header__fold" title={t(allFolded ? 'sidebar.expandAll' : 'sidebar.collapseAll')}
                aria-label={t(allFolded ? 'sidebar.expandAll' : 'sidebar.collapseAll')} onClick={() => collapseAll(!allFolded)}>
          <FoldIcon folded={allFolded} />
        </button>
        {isAdmin && (
          <div className="term-bar term-bar--new">
            <button className="ghost term-header__add" title={t('sidebar.addTerminal')} onClick={() => setShowNew(true)}>
              <PlusIcon size={14} /><span className="term-header__label">Terminal</span>
            </button>
            <button className="ghost term-header__scratch" type="button"
                    title={t('sidebar.scratchHint')} aria-label={t('sidebar.scratchTerminal')}
                    onClick={openScratch}>
              <BoltIcon size={14} />
            </button>
          </div>
        )}
      </div>

      {projects.length > 0 && (
        <>
        <div className="term-search-row">
        <div className="term-search" role="search">
          <SearchIcon size={13} />
          <input
            ref={searchRef}
            type="search"
            value={query}
            placeholder={t('sidebar.searchPlaceholder')}
            aria-label={t('sidebar.search')}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return
              // Primeiro Escape limpa; com o campo vazio, devolve o foco à página.
              e.preventDefault()
              if (query) setQuery('')
              else e.currentTarget.blur()
            }}
          />
          {query && (
            <button type="button" className="term-search__clear"
                    aria-label={t('sidebar.searchClear')} title={t('sidebar.searchClear')}
                    onClick={() => { setQuery(''); searchRef.current?.focus() }}>×</button>
          )}
        </div>
        <button type="button" className="ghost open-wide-search" title={t('globalSearch.title')} aria-label={t('globalSearch.title')}
                onClick={()=>searchAcross(true)}><ChatSearchIcon size={15} /></button>
        </div>
        </>
      )}

      <div className="term-list" onKeyDown={arrowNav}>
        {/* De cima para baixo: Aguardando você, Trabalhando, Fixados, os demais, Adiados, Assentados.
            Cada uma num contêiner fixo nesta ordem — trocar de seção é trocar de
            pai, então só a triagem (nunca o status de uma sessão) faz isso. */}
        <div className="strips"><WorkingStrip id="waiting" /><WorkingStrip id="working" /></div>
        {renderTriage('pinned')}
        {/* A conta é de terminais; um grupo recém-criado, ainda vazio, também mantém a seção à vista. */}
        {renderSection('rest', sections.tree.flatMap(projectsOf).length, () => (
          <div className="term-tree" data-testid="term-tree"
               onDragOver={(e) => {
                 if (!treeDrag) return
                 e.preventDefault()
                 const spot = spotAt(e)
                 if (spot !== undefined) mark(spot)
               }}
               onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) mark(null) }}
               onDrop={(e) => { e.preventDefault(); const spot = spotAt(e); void dropAt(spot === undefined ? over : spot) }}>
            {sections.tree.map(renderEntry)}
          </div>
        ), sections.tree.length === 0)}
        {renderTriage('snoozed')}
        {renderTriage('settled')}
        {projects.length === 0 && (
          <div className="term-list__empty">{t('sidebar.empty')}</div>
        )}
        {/* Tem terminal, mas o filtro escondeu todos: o texto de "crie o primeiro"
            diria a coisa errada aqui. */}
        {projects.length > 0 && filtering && visibleEntries.length === 0 && (
          <div className="term-list__empty">{searching
            ? <>{t(activeOnly || favoritesOnly ? 'sidebar.searchEmptyFiltered' : 'sidebar.searchEmpty', { query: query.trim() })}
              <button type="button" className="ghost" onClick={()=>searchAcross(true)}>{t('globalSearch.title')}</button></>
            : t(activeOnly && favoritesOnly ? 'sidebar.emptyFiltered' : activeOnly ? 'sidebar.emptyActive' : 'sidebar.emptyPinned')}</div>
        )}
        {/* zona de drop do FIM da lista (mandar pro final) — só da árvore */}
        {treeDrag !== null && (
          <div
            className={`term-list__endzone ${over?.key === 'root' && over.side === 'after' ? 'drop-target' : ''}`}
            onDragOver={(e) => { e.preventDefault(); mark({ key: 'root', side: 'after' }) }}
            onDragLeave={() => mark(null)}
            onDrop={(e) => { e.preventDefault(); void dropAt({ key: 'root', side: 'after' }) }}
          />
        )}
      </div>

      </>)}

      {/* wrapper ancora o grupo no rodapé mesmo quando o UsageCard não renderiza */}
      <div className="sidebar__bottom">
        {isAdmin && <UsageCard />}
        <div className="sidebar__footer">
          <div className="sidebar__footer-head">
            <span className="eyebrow sidebar__footer-title">{t('sidebar.interaction')}</span>
            <button className="sidebar__info-btn" title={t('interactionInfo.title')}
                    aria-label={t('interactionInfo.title')} onClick={() => setShowInfo(true)}>
              ⓘ
            </button>
          </div>
          {isAdmin && <button type="button" title={t('race.title')} aria-label={t('race.title')}
            className={`ghost sidebar__footer-row race-shortcut${view === 'race' ? ' active' : ''}`}
            onClick={() => useStore.getState().openRace()}>
            <span aria-hidden="true">🏁</span><span>{t('race.title')}</span>
          </button>}
          <div className="sidebar__footer-rows">
            <div className={`sidebar__footer-row ${view === 'board' ? 'active' : ''}`} onClick={openBoard} {...pressable}>
              <span>📌</span><span>{t('sidebar.board')}</span>
            </div>
            <div className={`sidebar__footer-row ${view === 'tasks' ? 'active' : ''}`} onClick={openTasks} {...pressable}>
              <span>🗂️</span><span>{t('sidebar.tasks')}</span>
            </div>
          </div>
        </div>
      </div>

      {menuFor && (
        <TerminalMenu project={menuFor.p} x={menuFor.x} y={menuFor.y} onDone={() => setMenuFor(null)}
          card={{ collapsed: collapsedCards.includes(menuFor.p.id), toggle: () => toggleCard(menuFor.p.id) }} />
      )}

      {groupMenuFor && createPortal(
        <div className="sess-pop__overlay" onClick={() => setGroupMenuFor(null)}>
          <div className="sess-pop glass" style={{ left: groupMenuFor.x, top: groupMenuFor.y, minWidth: 235 }} onClick={(e) => e.stopPropagation()}>
            <div className="sess-pop__eyebrow">{t(groupMenuFor.kind === 'sector' ? 'sidebar.editSector' : 'sidebar.editGroup')}</div>
            <div className="sess-pop__newgroup">
              <button type="button" className="ghost group-edit__icon" title={t(groupMenuFor.kind === 'sector' ? 'sidebar.sectorIcon' : 'sidebar.groupIcon')}
                      onClick={() => setShowGroupEmoji(true)}><Icon value={groupIcon} size={16} /></button>
              <input
                value={groupRename}
                onChange={(e) => setGroupRename(e.target.value)}
              />
            </div>
            <div className="group-edit__color">
              <ColorField value={groupColor} onChange={setGroupColor} />
            </div>
            <div className="sess-pop__newgroup">
              <button style={{ flex: 1 }} disabled={!groupRename.trim()} onClick={() => {
                const { kind, id } = groupMenuFor
                const patch = { name: groupRename.trim(), icon: groupIcon, color: groupColor }
                const save = kind === 'sector' ? updateSector(id, patch) : updateGroup(id, patch)
                // Fechar ANTES de saber o resultado era o que sumia com o motivo: o
                // servidor recusava o ícone e a tela não tinha o que dizer.
                setGroupError('')
                void save
                  .then(refetchAll)
                  .then(() => setGroupMenuFor(null))
                  .catch((err: Error) => setGroupError(err.message))
              }}>{t('common.save')}</button>
            </div>
            {groupError && <div className="sess-pop__error" role="alert">{groupError}</div>}
            <div className="sess-pop__item" onClick={() => {
              const { kind, id } = groupMenuFor
              setGroupMenuFor(null)
              void (kind === 'sector' ? deleteSector(id) : deleteGroup(id)).then(refetchAll).catch(() => {})
            }}>
              <span>🗑</span><span>{t(groupMenuFor.kind === 'sector' ? 'sidebar.deleteSector' : 'sidebar.deleteGroup')}</span>
            </div>
            <div className="sess-pop__hint">{t(groupMenuFor.kind === 'sector' ? 'sidebar.deleteSectorHint' : 'sidebar.deleteGroupHint')}</div>
          </div>
        </div>,
        document.body,
      )}

      {resumeModel.dialog}
      {reviveFor && (
        <EnginePickerMenu session={reviveFor.s}
          engines={pickableEngines(engines, listedOf(projects.find((p) => p.id === reviveFor.s.projectId)))}
          x={reviveFor.x}
          y={reviveFor.y}
          onClose={() => setReviveFor(null)}
          onPick={(engineId) => {
            const { s } = reviveFor
            setReviveFor(null)
            const before=useStore.getState()
            const here=()=>before.activeLocalId===useStore.getState().activeLocalId && before.view===useStore.getState().view && sameAccess(before.me,useStore.getState().me)
            void startOrReviveEngine(s.projectId, engineId, useStore.getState().sessions)
              .then(localId=>{if(here()) openSession(localId)})
              .catch(error=>{if(here()) resumeModel.recover(error)})
          }}
        />
      )}

      {showGroupEmoji && createPortal(
        // .overlay-above-popover: o editor do grupo vive num .sess-pop__overlay (z-60);
        // sem elevar o picker (z-50) acima dele, o backdrop invisível do popover
        // intercepta todo clique no emoji e fecha o editor.
        <div className="overlay-above-popover">
          <IconPicker value={groupIcon} onSelect={(e) => { setGroupIcon(e); setShowGroupEmoji(false) }} onClose={() => setShowGroupEmoji(false)} />
        </div>,
        document.body,
      )}
      {showAppearance && <AppearancePanel onClose={() => setShowAppearance(false)} />}
      {showInfo && <InteractionInfo onClose={() => setShowInfo(false)} />}
      {showNew && <NewProjectModal onClose={() => setShowNew(false)} />}
      {startFor && <StartSessionModal project={startFor} onClose={() => setStartFor(null)} />}
      {scratchDraft && (
        <StartSessionModal project={scratchDraft} create={(engineId) => createScratch(scratchDraft.name, engineId)} onClose={() => setScratchDraft(null)} />
      )}
    </div>
  )
}

/**
 * O goal que o selo do cartão mostra, de algum motor do projeto, como uma string
 * `status:turns:max` (ou `null`). Prefere um goal que não acabou a um cumprido.
 * Só uma string, só com turno e estado: a lateral não se redesenha quando muda
 * o que o selo não mostra (critério, evidência, outros campos, outros projetos).
 */
const goalMarkerKey = (states: Record<string, TerminalState>, projectId: number): string | null => {
  let done: string | null = null
  for (const st of Object.values(states)) {
    if (st.projectId !== projectId || !st.goal) continue
    const key = `${st.goal.status}:${st.goal.turns}:${st.goal.max}`
    if (st.goal.status !== 'done') return key
    done ??= key
  }
  return done
}

/**
 * Selo do cartão da lateral: o terminal tem goal (`/goal`), com "🎯 n/20" e o
 * estado na dica. Como a marca do limite: no cartão expandido, na linha de
 * status (`inStatus`); no colapsado, na linha do nome, encolhendo antes dele.
 * ESTÁTICO, sem pulso nem transição: a interface precisa andar sem GPU (AGENTS.md).
 */
export const GoalCardMarker = memo(function GoalCardMarker({ projectId, inStatus = false }: { projectId: number; inStatus?: boolean }) {
  const { t } = useTranslation()
  const marker = useStore((s) => goalMarkerKey(s.terminalStates, projectId))
  if (!marker) return null
  const [status, turns, max] = marker.split(':')
  const label = t('goal.cardMarker', { turns, max, status: t(`goal.status.${status as GoalStatus}`) })
  return (
    <span data-testid="goal-marker" className={`term-card__goal term-card__goal--${status}${inStatus ? ' term-card__goal--in-status' : ''}`} role="img"
          aria-label={label} title={label}>🎯 {turns}/{max}</span>
  )
})
