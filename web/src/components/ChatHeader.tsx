import { Fragment, useContext, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { closeSplit, selectSide, splitBar, useStore } from '../store'
import { displayStatusKey } from '../engineSession'
import { useTabLine } from '../tabDirectory'
import { usePane } from '../pane'
import { WsContext } from '../wsContext'
import type { Project, SessionInfo } from '../types'
import { BrowserButton, SideButton } from '../browser/BrowserButton'
import { ConfirmDialog } from './ConfirmDialog'
import { EngineTabs } from './EngineTabs'
import { Icon } from './Icon'
import { MoreIcon, SearchIcon } from './MenuIcons'
import { ProgressButton } from './ProgressColumn'
import { hhmm } from './SideColumn'
import { TerminalMenu } from './TerminalMenu'

/**
 * As partes do cabeçalho de uma conversa. Na tela dividida, cada lado tem os botões dele
 * (Progresso, Navegador, Terminal Raw e busca). O nome do terminal e as abas ficam em cima
 * das duas quando o terminal é o mesmo, e em cada lado quando são dois.
 */

export function RawButton({session,parallel=false}:{session:SessionInfo;parallel?:boolean}){
  const { t } = useTranslation()
  const ws = useContext(WsContext)
  const acp=useStore(s=>s.engines.find(e=>e.id===session.engine)?.acp)
  const openTerminal=useStore(s=>s.openTerminal)
  function current(){
    const s=useStore.getState()
    return s.view==='chat'&&(parallel?s.beside:s.activeLocalId)===session.localId&&
      !!s.sessions[session.localId]&&s.sessions[session.localId].generation===session.generation&&
      s.sessions[session.localId].engineSessionId===session.engineSessionId
  }
  const [handoffDialog, setHandoffDialog] = useState(false)
  const [pending, setPending] = useState(false)
  // A chave do botão muda junto com sessão e geração. Um interrupt
  // atrasado não pode abrir o Raw de outra execução.
  useEffect(() => {
    if (!pending) return
    if (!current()) {setPending(false);return}
    if (session.status==='working') {
      const timer=setTimeout(()=>setPending(false),5000)
      return ()=>clearTimeout(timer)
    }
    setPending(false)
    if (session.status==='idle'||session.status==='needs_attention'||session.status==='starting')
      openTerminal(session.localId)
  }, [pending,session.status,session.localId])

  if (acp) return null
  // A aba pode estar aguardando a primeira mensagem, ainda sem conversa nativa.
  const canOpenTerminal =
    session?.status === 'idle' || session?.status === 'needs_attention' ||
    session?.status === 'working' || session?.status === 'starting'

  const handleOpenTerminal = () => {
    if (!current()) return
    if (session.status === 'working') { setHandoffDialog(true); return }
    openTerminal(session.localId)
  }

  return <>
        <button className="ghost hdr-btn"
                aria-label={t('chat.openInTerminal')} disabled={!canOpenTerminal||pending}
                title={!canOpenTerminal ? t('chat.handoffUnavailable') : t('chat.openInTerminal')}
                onClick={handleOpenTerminal}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
               strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2" /><path d="m7 10 3 2-3 2" /><path d="M13 15h4" />
          </svg>
          <span className="btn-label">{t('chat.openInTerminal')}</span>
        </button>
      {handoffDialog && (
        <ConfirmDialog
          title={t('chat.handoffTitle')}
          message={t('chat.handoffWorking')}
          onConfirm={() => {
            setHandoffDialog(false)
            if (!current()) return
            ws?.send({ type: 'interrupt', localId: session.localId })
            setPending(true)
          }}
          onClose={() => setHandoffDialog(false)}
        />
      )}
  </>
}

/** O mesmo menu do cartão da lista: quem lê a conversa não volta à lateral para renomear o terminal ou abrir a pasta dele. */
export function MoreButton({ project, localId, delivery }: {
  project: Project; localId: string
  /** O que abre a última entrega, se há uma. Só é consultado com o menu aberto. */
  delivery?: () => (() => void) | undefined
}) {
  const { t } = useTranslation()
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  return <>
    <button className="ghost chat-header__more" title={t('sidebar.options')} aria-label={t('sidebar.options')}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              setAt({ x: r.left, y: r.bottom + 6 })
            }}>
      <MoreIcon size={14} />
    </button>
    {at && <TerminalMenu project={project} localId={localId} x={at.x} y={at.y} onDone={() => setAt(null)} onDelivery={delivery?.()} />}
  </>
}

/** O nome do terminal e as abas dele. `localId`: a conversa aberta, ou a do lado selecionado quando o cabeçalho é dos dois. */
export function TerminalTitle({ project, localId }: { project: Project; localId: string }) {
  const { t } = useTranslation()
  // Contagem, não `filter`: um selector que devolve array novo re-renderiza a cada atualização do store.
  const shared = useStore((s) => s.projects.filter((p) => p.path === project.path).length > 1)
  // Ramo (`/fork`): o nome do original, só enquanto ele está na lista (apagado, o servidor zera o `forkedFrom`).
  const forkOf = useStore((s) => (project.forkedFrom != null ? s.projects.find((p) => p.id === project.forkedFrom)?.name : undefined))
  return <>
    {/* Ícone + nome num só bloco para o celular poder escondê-los: lá a topbar
        já mostra o nome do projeto, e repeti-lo custava uma linha inteira
        de um cabeçalho que precisa caber em uma. */}
    <span className="chat-header__project">
      <Icon value={project.icon} size={20} />
      <strong>{project.name}</strong>
      {shared && (
        <span className="chat-header__shared" data-testid="shared-path" title={t('chat.sharedPathTitle')}>
          ⫽ {t('chat.sharedPath')}
        </span>
      )}
      {forkOf != null && (
        <span className="chat-header__fork">
          {project.forkedCutAt && hhmm(project.forkedCutAt)
            ? `${t('branch.fork.of', { name: forkOf })} · ${t('branch.side.copyUntil', { time: hhmm(project.forkedCutAt) })}`
            : t('branch.fork.of', { name: forkOf })}
        </span>
      )}
    </span>
    <EngineTabs key={project.id} projectId={project.id} activeLocalId={localId} />
  </>
}

export function ViewButtons({ session }: { session: SessionInfo }) {
  const second = !!usePane()
  const { projectId, engine, localId } = session
  return <>
    <ProgressButton projectId={projectId} engine={engine} sessionStatus={session.status} />
    <SideButton projectId={projectId} engine={engine} />
    <BrowserButton projectId={projectId} engine={engine} tabId={session.extraTab ? session.tabId : undefined} />
    <RawButton key={JSON.stringify([localId,session.generation,session.engineSessionId])} session={session} parallel={second} />
  </>
}

/** O nome da conversa de um lado: diz qual é e a seleciona. */
function PaneName({ session }: { session: SessionInfo }) {
  const { t } = useTranslation()
  const second = !!usePane()
  const line = useTabLine(session.localId)
  const selected = useStore((s) => !!s.besideFocused === second)
  return (
    <button type="button" className="ghost split-name" data-secondary={second} aria-pressed={selected} onClick={() => selectSide(second)}>
      <strong>{line}</strong> · {t(`status.${displayStatusKey(session)}` as 'status.idle')}
    </button>
  )
}

export function SplitTools() {
  const { t } = useTranslation()
  return <Fragment>
    <button type="button" className="ghost hdr-btn split-tool" title={t('split.swap')} aria-label={t('split.swap')}
            onClick={() => useStore.setState((s) => ({ splitSwapped: !s.splitSwapped }))}>⇄</button>
    <button type="button" className="ghost hdr-btn split-tool" title={t('split.close')} aria-label={t('split.close')} onClick={closeSplit}>×</button>
  </Fragment>
}

/**
 * O cabeçalho de um lado. `bare`: os botões e o menu já estão na barra do alto do celular.
 * `onFind`: a busca deste lado; só na tela dividida ganha botão.
 */
export function ChatHeader({ project, session, bare, delivery, onFind }: {
  project: Project; session: SessionInfo; bare?: boolean; delivery?: () => (() => void) | undefined; onFind?: () => void
}) {
  const { t } = useTranslation()
  const second = !!usePane()
  const bar = useStore(splitBar)
  const right = useStore((s) => !!s.splitSwapped !== second)
  // Ao lado do gestor, o executor é só acompanhado: sem abas nem botões que troquem a conversa dele.
  const watching = useStore((s) => second && !!s.executorPanel)
  const short = bar === 'shared' || watching
  return (
    // O `display` mora no CSS (.chat-header), não aqui: o modo Zen esconde o
    // cabeçalho por `.app.zen .chat-header`.
    <div className={`chat-header${short ? ' chat-header--pane' : ''}`}>
      {short ? <PaneName session={session} /> : <>
        {!bare && <MoreButton project={project} localId={session.localId} delivery={delivery} />}
        <TerminalTitle project={project} localId={session.localId} />
      </>}
      {session.status === 'dead' && session.detail && !second && (
        <span className="chat-header__detail">{session.detail.slice(0, 140)}</span>
      )}
      {!bare && !watching && <ViewButtons session={session} />}
      {bar && onFind && (
        <button type="button" className="ghost hdr-btn" title={t('find.placeholder')} aria-label={t('find.placeholder')} onClick={onFind}>
          <SearchIcon size={15} />
        </button>
      )}
      {bar === 'own' && right && <SplitTools />}
    </div>
  )
}
