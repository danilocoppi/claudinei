import { deferred } from '../deferred'
import { canOpenBeside, conversationTitle, openBeside } from '../store'
import { TreeDialog } from './Worktree'
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import {
  createGroup, createSector, deleteAction, fetchActions, fetchGroups,
  fetchLocalApps, fetchPluginAnalysis, fetchProjects, fetchSectors, openLocalApp, setProjectGroup,
  setProjectSector, type Action, type LocalApp,
} from '../api'
import { useStore } from '../store'
import { copyText } from '../clipboard'
import { ClockIcon, CodeIcon, CopyIcon, EditIcon, FolderIcon, PageIcon, PlayIcon, SettleIcon, StarIcon, TerminalIcon, TrashIcon } from './MenuIcons'
import { ActionEditor } from './ActionEditor'
import { DeleteProjectDialog } from './DeleteProjectDialog'
import { PagesListDialog } from './PagesListDialog'
import { PluginAnalysisDialog, shortDate } from './PluginAnalysisDialog'
import { listedOf } from '../terminalEngines'
import { usePagesStore } from '../pages/pagesStore'
import type { Project } from '../types'
import { ViewportPopover } from './ViewportPopover'
import { useDialogKeys } from './undo/useDialogKeys'
import { arrowNav } from '../press'
import { Icon } from './Icon'
import { WsContext } from '../wsContext'
import { applyTriage, type TriagePatch } from '../triageActions'
import { snoozeUntil, triageStateOf } from '../triageSections'

const PrivateHistory = deferred(() => import('./PrivateCards').then(m => m.PrivateHistory))
const WorkflowsView = deferred(() => import('./WorkflowsView').then(m => m.WorkflowsView))
const RemoteDialog = deferred(() => import('./RemoteControl').then(m => m.RemoteDialog))
const NewProjectModal = deferred(() => import('./NewProjectModal').then(m => m.NewProjectModal))

/** As opções de adiar, na ordem do submenu. */
const SNOOZE_CHOICES = [
  { id: '1h', label: 'triage.snooze1h' },
  { id: 'tomorrow', label: 'triage.snoozeTomorrow' },
  { id: 'monday', label: 'triage.snoozeMonday' },
] as const

/** Abrir no desktop, na ordem em que aparecem no menu. */
const LOCAL_ACTIONS: { id: LocalApp; Icon: typeof FolderIcon; label: string }[] = [
  { id: 'folder', Icon: FolderIcon, label: 'sidebar.openFolder' },
  { id: 'vscode', Icon: CodeIcon, label: 'sidebar.openVscode' },
  { id: 'terminal', Icon: TerminalIcon, label: 'sidebar.openTerminal' },
]

/** Uma linha do menu: botão de verdade, para o foco, o Enter e as setas. */
function Item({ icon, children, sub, danger, testid, trail, ...rest }: {
  icon?: ReactNode; trail?: string; children: ReactNode; sub?: boolean; danger?: boolean; testid?: string
  title?: string; 'aria-expanded'?: boolean; onClick: () => void
}) {
  return <button type="button" data-nav="" data-testid={testid} {...rest}
    className={`sess-pop__item${sub ? ' sess-pop__item--sub' : ''}${danger ? ' sess-pop__item--danger' : ''}`}>
    {typeof icon === 'string' ? <span className="sess-pop__sign" aria-hidden="true">{icon}</span> : icon}<span>{children}</span>{trail && <i className="sess-pop__caret" aria-hidden="true">{trail}</i>}
  </button>
}

/**
 * O menu de opções de um terminal — o que abre nas três bolinhas.
 *
 * Mora aqui, e não na barra lateral, porque é usado em DOIS lugares: no cartão da
 * lista e no título do terminal aberto. Quem está lendo a conversa não devia ter
 * que voltar à lista para renomear o terminal ou abrir a pasta dele.
 *
 * O componente cuida do ciclo inteiro — o popover, o formulário de edição e a
 * confirmação de exclusão —, e só avisa `onDone` quando tudo acabou. Se ele
 * desmontasse ao fechar o popover, o modal que o item abriu morreria junto.
 *
 * Os grupos seguem o que se vem fazer aqui, do mais comum ao mais raro: a conversa aberta,
 * o lugar na lista, rodar algo, abrir nesta máquina, configurar; e, separado no fim, excluir.
 * O foco entra no primeiro item, as setas andam, e ao fechar ele volta a quem abriu o menu.
 *
 * `localId`: o terminal da conversa, só no título do terminal aberto. Com ele e
 * com páginas visuais carregadas, o menu ganha "Páginas desta conversa (n)".
 * No cartão da lateral não vem: a lista de páginas só existe da conversa aberta.
 */
export function TerminalMenu({ project, localId, x, y, onDone, onDelivery, card }: {
  /** Só no cartão da lateral: no toque, recolher sai da linha do nome e vem para cá. */
  card?: { collapsed: boolean; toggle(): void }
  project: Project
  localId?: string
  x: number
  y: number
  onDone: () => void
  onDelivery?: () => void
}) {
  const { t, i18n } = useTranslation()
  const [phase, setPhase] = useState<'menu' | 'edit' | 'delete' | 'action' | 'pages' | 'plugins' | 'remote' | 'workflows' | 'private' | 'tree'>('menu')
  const admin = useStore(s => s.me?.isAdmin)
  // Todas as páginas da conversa, inclusive as que já têm lugar nela.
  const pageCount = usePagesStore((s) => (localId ? s.byLocal[localId]?.length ?? 0 : 0))
  const [newGroupName, setNewGroupName] = useState('')
  const [newSectorName, setNewSectorName] = useState('')
  const [localApps, setLocalApps] = useState<Partial<Record<LocalApp, boolean>> & { local?: boolean }>({})
  const [actions, setActions] = useState<Action[]>([])
  // Indefinido = criando; definido = editando aquela.
  const [editingAction, setEditingAction] = useState<Action | undefined>()
  const openActionRun = useStore((s) => s.openActionRun)
  const ws = useContext(WsContext)
  const besideTargets = useStore(s => Object.values(s.sessions)
    .filter(x => x.projectId === project.id && canOpenBeside(s, x.localId))
    .map(x => x.localId).join(' '))
  const [opener] = useState(() => document.activeElement as HTMLElement | null)
  const box = useRef<HTMLDivElement>(null)
  const onKeys = useDialogKeys(box, onDone, phase === 'menu')
  useEffect(() => { if (phase === 'menu') box.current?.querySelector<HTMLElement>('[data-nav]')?.focus({ preventScroll: true }) }, [phase])
  const triageItem = useStore((s) => s.triage[project.id])
  const [snoozeOpen, setSnoozeOpen] = useState(false)

  const groups = useStore((s) => s.groups)
  const sectors = useStore((s) => s.sectors)
  const setProjects = useStore((s) => s.setProjects)
  const setGroups = useStore((s) => s.setGroups)
  const setSectors = useStore((s) => s.setSectors)

  /** Mover mexe na árvore inteira: os três precisam voltar juntos. */
  const refetchAll = async () => {
    setProjects(await fetchProjects())
    setGroups(await fetchGroups())
    setSectors(await fetchSectors())
  }

  // Quem decide o que dá para abrir é o SERVIDOR: ele sabe se a requisição é local
  // E se o binário existe. Item morto seria pior que item nenhum.
  useEffect(() => { void fetchLocalApps().then(setLocalApps).catch(() => setLocalApps({})) }, [])

  // Análise de plugins: só terminais com Claude (plugins são do Claude Code). O item mostra
  // quando foi a última análise deste projeto; `undefined` = ainda carregando.
  const hasClaude = listedOf(project).includes('claude')
  const [pluginsAt, setPluginsAt] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    if (!hasClaude) return
    void fetchPluginAnalysis(project.id)
      .then((r) => setPluginsAt(r.analysis?.analyzedAt ?? null))
      .catch(() => setPluginsAt(null))
  }, [project.id, hasClaude])

  // Ações aparecem também remoto (decisão 2026-09): elas rodam no SERVIDOR por
  // definição — "disparar o deploy do celular" é o caso de uso — e a régua de
  // acesso é a do projeto, a mesma do chat. Diferente dos "abrir em…", que
  // abririam janela na máquina errada e continuam só locais.
  useEffect(() => {
    void fetchActions(project.id)
      .then((a) => setActions(Array.isArray(a) ? a : []))
      .catch(() => setActions([]))
  }, [project.id])

  const fechaEEntao = (fn: () => void | Promise<unknown>) => () => { onDone(); void fn() }

  // Triagem: o menu fecha e a ação segue (o aviso de desfazer vive no App). O
  // pedido é montado no clique, não ao desenhar: "1 h" conta de quando se clicou.
  const pinned = !!triageItem?.pinned
  const settled = !!triageItem?.settled
  const snoozed = triageStateOf(triageItem, Date.now()) === 'snoozed'
  const triage = (patch: () => TriagePatch, label: 'triage.didPin' | 'triage.didUnpin' | 'triage.didSettle' | 'triage.didUnsettle' | 'triage.didSnooze' | 'triage.didUnsnooze') =>
    fechaEEntao(() => applyTriage(project.id, patch(), t(label, { name: project.name }), ws))

  const criarGrupoEMover = async () => {
    const name = newGroupName.trim()
    if (!name) return
    onDone()
    setNewGroupName('')
    try {
      const g = await createGroup(name)
      await setProjectGroup(project.id, g.id)
      await refetchAll()
    } catch { /* mantém como está */ }
  }

  const criarSetorEMover = async () => {
    const name = newSectorName.trim()
    if (!name) return
    onDone()
    setNewSectorName('')
    try {
      const sec = await createSector(name)
      await setProjectSector(project.id, sec.id)
      await refetchAll()
    } catch { /* mantém como está */ }
  }

  if (phase === 'action') {
    return (
      <ActionEditor
        projectId={project.id}
        action={editingAction}
        onSaved={() => { void fetchActions(project.id).then(setActions).catch(() => {}); setPhase('menu') }}
        onClose={() => setPhase('menu')}
      />
    )
  }
  if (admin && phase === 'private') return <PrivateHistory projectId={project.id} close={onDone}/>
  if (admin && phase === 'workflows') return <WorkflowsView projectId={project.id} close={onDone} />
  if (admin && phase === 'tree') return <TreeDialog project={project} close={onDone} />
  if (admin && phase === 'remote') return <RemoteDialog projectId={project.id} localId={localId} close={onDone} />
  if (phase === 'edit') return <NewProjectModal editProject={project} onClose={onDone} />
  if (phase === 'delete') return <DeleteProjectDialog project={project} onDeleted={onDone} onClose={onDone} />
  if (phase === 'pages' && localId) return <PagesListDialog localId={localId} onClose={onDone} />
  if (phase === 'plugins') return <PluginAnalysisDialog project={project} onClose={onDone} />

  const place = [groups.find((g) => g.id === project.groupId)?.name, sectors.find((x) => x.id === project.sectorId)?.name].filter(Boolean).join(' · ')
  return createPortal(
    <div className="sess-pop__overlay" onClick={onDone}>
      <ViewportPopover x={x} y={y} minWidth={230}>
        <div ref={box} tabIndex={-1} className="term-menu" role="group" aria-label={`${t('sidebar.options')} · ${project.name}`}
             onKeyDown={(e) => { onKeys(e); if (!e.defaultPrevented) arrowNav(e) }}>
        <div className="sess-pop__head"><Icon value={project.icon} size={14} /><strong>{project.name}</strong></div>

        {/* A CONVERSA ABERTA */}
        {besideTargets && besideTargets.split(' ').map(id =>
          <Item key={id} icon="◫" onClick={fechaEEntao(() => openBeside(id, opener))}>
            {t('split.open')} · {conversationTitle(useStore.getState(), id)}
          </Item>)}
        {onDelivery && <Item icon="✓" onClick={fechaEEntao(onDelivery)}>{t('studio.latest')}</Item>}
        {localId && pageCount > 0 && <Item testid="menu-pages" icon={<PageIcon />} onClick={() => setPhase('pages')}>{t('pages.listItem', { n: pageCount })}</Item>}
        {admin && <Item icon={<TerminalIcon />} onClick={() => setPhase('remote')}>{t('remote.title')}</Item>}

        {/* NA LISTA — fixar, assentar e adiar valem só para quem clicou. O horário do
            adiamento sai daqui já absoluto, no fuso do navegador. */}
        <div className="sess-pop__sep" />
        <div className="sess-pop__eyebrow">{t('triage.menu')}</div>
        <Item testid="menu-pin" icon={<StarIcon filled={pinned} />}
              onClick={triage(() => ({ pinned: !pinned }), pinned ? 'triage.didUnpin' : 'triage.didPin')}>{t(pinned ? 'triage.unpin' : 'triage.pin')}</Item>
        <Item testid="menu-settle" icon={<SettleIcon />}
              onClick={triage(() => ({ settled: !settled }), settled ? 'triage.didUnsettle' : 'triage.didSettle')}>{t(settled ? 'triage.unsettle' : 'triage.settle')}</Item>
        {/* Submenu que abre no próprio menu, no clique: um flyout lateral sairia
            da tela no cartão encostado na borda e não existe no toque. */}
        <Item testid="menu-snooze" icon={<ClockIcon />} aria-expanded={snoozeOpen} trail={snoozeOpen ? '▾' : '▸'} onClick={() => setSnoozeOpen((o) => !o)}>{t('triage.snooze')}</Item>
        {snoozeOpen && (
          <>
            {SNOOZE_CHOICES.map((c) => (
              <Item key={c.id} sub testid={`menu-snooze-${c.id}`}
                    onClick={triage(() => ({ snoozedUntil: snoozeUntil(c.id, new Date()).toISOString() }), 'triage.didSnooze')}>{t(c.label)}</Item>
            ))}
            {snoozed && <Item sub testid="menu-unsnooze" onClick={triage(() => ({ snoozedUntil: null }), 'triage.didUnsnooze')}>{t('triage.unsnooze')}</Item>}
          </>
        )}
        {card && <Item icon={card.collapsed ? '⌄' : '⌃'} onClick={fechaEEntao(card.toggle)}>{t(card.collapsed ? 'sidebar.expandCard' : 'sidebar.collapseCard')}</Item>}
        {/* Grupo e setor em dropdown: com uma dúzia de cada, a lista de itens transformava
            o popover numa página rolante. Fechados sob o lugar atual: quem abre o menu quase
            nunca vem mudar isso. O setor aparece mesmo sem nenhum cadastrado: aqui é o único
            caminho para o primeiro. */}
        <details className="sess-pop__place">
          <summary className="sess-pop__item" data-nav=""><FolderIcon /><span>{t('sidebar.group')} · {t('sidebar.sector')}{place && <small className="sess-pop__hint">{place}</small>}</span></summary>
          <label className="sess-pop__field">
            <span>{t('sidebar.group')}</span>
            <select data-testid="menu-group" value={project.groupId ?? ''}
                    onChange={(e) => {
                      const groupId = e.target.value ? Number(e.target.value) : null
                      onDone()
                      void setProjectGroup(project.id, groupId).then(refetchAll).catch(() => {})
                    }}>
              <option value="">{t('sidebar.noGroup')}</option>
              {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </label>
          <div className="sess-pop__newgroup">
            <input
              value={newGroupName}
              placeholder={t('sidebar.newGroupPlaceholder')}
              aria-label={t('sidebar.newGroupPlaceholder')}
              onChange={(e) => setNewGroupName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void criarGrupoEMover() }}
            />
            <button title={t('sidebar.newGroup')} aria-label={t('sidebar.newGroup')} disabled={!newGroupName.trim()}
                    onClick={() => void criarGrupoEMover()}>＋</button>
          </div>
          <label className="sess-pop__field">
            <span>{t('sidebar.sector')}</span>
            <select data-testid="menu-sector" value={project.sectorId ?? ''}
                    onChange={(e) => {
                      const sectorId = e.target.value ? Number(e.target.value) : null
                      onDone()
                      void setProjectSector(project.id, sectorId).then(refetchAll).catch(() => {})
                    }}>
              <option value="">{t('sidebar.noSector')}</option>
              {sectors.map((sec) => <option key={sec.id} value={sec.id}>{sec.name}</option>)}
            </select>
          </label>
          <div className="sess-pop__newgroup">
            <input
              data-testid="menu-new-sector"
              value={newSectorName}
              placeholder={t('sidebar.newSectorPlaceholder')}
              aria-label={t('sidebar.newSectorPlaceholder')}
              onChange={(e) => setNewSectorName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void criarSetorEMover() }}
            />
            <button title={t('sidebar.newSector')} aria-label={t('sidebar.newSector')} disabled={!newSectorName.trim()}
                    onClick={() => void criarSetorEMover()}>＋</button>
          </div>
        </details>

        {/* AÇÕES — comandos que este terminal repete com um clique. São deste
            terminal só (o mesmo `npm run deploy` publica coisas diferentes em
            pastas diferentes) e rodam SEMPRE no servidor — remoto, o aviso ao
            lado do título deixa isso dito antes do clique. Agendas, automações e Race
            vêm logo depois: também são coisas que rodam. */}
        <div className="sess-pop__sep" />
        <div className="sess-pop__eyebrow sess-pop__eyebrow--row">
          <span>
            {t('actions.section')}
            {!localApps.local && <span className="sess-pop__hint"> · {t('actions.remoteHint')}</span>}
          </span>
          <button type="button" className="sess-pop__add" data-testid="action-new" title={t('actions.new')} aria-label={t('actions.new')}
                  onClick={() => { setEditingAction(undefined); setPhase('action') }}>＋</button>
        </div>
        {actions.length === 0 && <div className="sess-pop__empty">{t('actions.empty')}</div>}
        {actions.map((a) => (
          <div key={a.id} className="sess-pop__item sess-pop__item--act" data-testid={`action-${a.id}`}
               onClick={() => {
                 // O menu fecha; a caixinha vive no App e segue rodando.
                 onDone()
                 openActionRun({ actionId: a.id, name: a.name, autoClose: a.autoClose })
               }}>
            {/* O clique sobe até a linha. */}
            <button type="button" data-nav="" className="sess-pop__act-name"><PlayIcon /><span>{a.name}</span></button>
            {a.running && <span className="sess-pop__act-live" title={t('actions.running')} />}
            <button type="button" className="sess-pop__act-btn" title={t('common.edit')} aria-label={`${t('common.edit')} · ${a.name}`}
                    onClick={(e) => { e.stopPropagation(); setEditingAction(a); setPhase('action') }}>
              <EditIcon />
            </button>
            <button type="button" className="sess-pop__act-btn sess-pop__act-btn--danger" title={t('common.delete')} aria-label={`${t('common.delete')} · ${a.name}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      void deleteAction(a.id)
                        .then(() => setActions((prev) => prev.filter((x) => x.id !== a.id)))
                        .catch(() => {})
                    }}>
              <TrashIcon />
            </button>
          </div>
        ))}
        <Item icon={<ClockIcon />} title={t('schedules.openTitle')} onClick={fechaEEntao(() => useStore.getState().openSchedules(project.id))}>{t('schedules.open')}</Item>
        {admin==null && <small className="sess-pop__empty">{t('flows.login')}</small>}
        {admin && <Item icon="↳" onClick={() => setPhase('workflows')}>{t('flows.title')}</Item>}
        {admin !== false && <Item icon="🏁" onClick={fechaEEntao(() => useStore.getState().openRace(project.id))}>{t('race.new')}</Item>}

        {/* NESTA MÁQUINA — o rótulo não é enfeite: estas ações somem quando se
            acessa de outro computador. Sem ele, o menu só encolheria, sem dizer
            por quê. */}
        <div className="sess-pop__sep" />
        <div className="sess-pop__eyebrow">{t('sidebar.onThisMachine')}</div>
        {LOCAL_ACTIONS.filter((a) => localApps[a.id]).map((a) => (
          <Item key={a.id} icon={<a.Icon />} onClick={fechaEEntao(() => openLocalApp(project.id, a.id).catch(() => {}))}>{t(a.label as 'sidebar.openFolder')}</Item>
        ))}
        <Item icon={<CopyIcon />} onClick={fechaEEntao(() => copyText(project.path))}>{t('sidebar.copyPath')}</Item>

        {/* CONFIGURAÇÕES do terminal: o que se mexe de vez em quando. */}
        <div className="sess-pop__sep" />
        <div className="sess-pop__eyebrow">{t('remote.settings')}</div>
        <Item icon={<EditIcon />} onClick={() => setPhase('edit')}>{t('sidebar.editTerminal')}</Item>
        {admin && <Item icon="⑂" onClick={() => setPhase('tree')}>Git worktree</Item>}
        {hasClaude && <Item testid="menu-plugins" icon={<CodeIcon />} onClick={() => setPhase('plugins')}>
          {t('plugins.menuItem')}
          {pluginsAt !== undefined && (
            <span className="sess-pop__hint"> · {pluginsAt ? t('plugins.lastAt', { date: shortDate(pluginsAt, i18n.language) }) : t('plugins.never')}</span>
          )}
        </Item>}
        {admin && <Item icon="▣" onClick={() => setPhase('private')}>{t('privateCard.history')}</Item>}

        {/* O irreversível por último, separado e tingido. Antes era o SEGUNDO item
            do menu, encostado em Editar — no ponto de maior tráfego do ponteiro. */}
        <div className="sess-pop__sep" />
        <Item danger icon={<TrashIcon />} onClick={() => setPhase('delete')}>{t('sidebar.deleteTerminal')}</Item>
        </div>
      </ViewportPopover>
    </div>,
    document.body,
  )
}
