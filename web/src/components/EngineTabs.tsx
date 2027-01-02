import { usePrivatePending } from '../privateState'
import { deferred } from '../deferred'
import {sameAccess} from '../sameAccess'
import { useResumeModel } from './ResumeModel'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { canOpenBeside, openBeside, progressKey, useStore } from '../store'
import { isLive, isWaitingForYou, sessionForEngine, startOrReviveEngine, displayStatusKey, dotClassOf } from '../engineSession'
import { arrowNav } from '../press'
import { hiddenEngines, listedOf, tabEngines } from '../terminalEngines'
import type { TabDialogAction } from './TabDialog'
import { multi, tabName, tabsUrl, refreshChoices, type TabLabel } from '../tabDirectory'
import { req, setProjectEngines, stopSession } from '../api'
import type { SessionInfo, SessionStatus } from '../types'
import { EngineIcon } from './EngineIcon'
import { ConfirmDialog } from './ConfirmDialog'
import { ContextMeter } from './ContextMeter'
import { ViewportPopover } from './ViewportPopover'
import { ActionPopup, type PopupItem } from './ActionPopup'
import { HandoffMenu } from './HandoffMenu'
import { StopServersDialog } from '../browser/StopServersDialog'
import { serversOf, stopAll, type EngineServer } from '../browser/serversOnStop'

// Lugar do botão das abas fora da faixa: 30 px e o vão (ver .engine-tabs__edge no CSS).
const EDGE = 34

const TabDialog = deferred(() => import('./TabDialog').then(m => m.TabDialog))
const TransferDialog = deferred(() => import('./TransferDialog').then(m => m.TransferDialog))
const NewProjectModal = deferred(() => import('./NewProjectModal').then(m => m.NewProjectModal))

/** Ações independentes da seleção. O menu nunca migra para outra sessão. */
function EngineActions({ transfer, session, label, canSwap, onStop, extra }: {
  transfer:(s:SessionInfo,button:HTMLElement|null)=>void
  extra:PopupItem[]
  session?: SessionInfo
  label: string
  canSwap: boolean
  onStop(): void
}) {
  const { t } = useTranslation()
  const button = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const [swap, setSwap] = useState(false)
  const title = `${t('sidebar.options')} · ${label}`
  function actions(): PopupItem[] {
    const items: PopupItem[] = []
    if (session && canOpenBeside(useStore.getState(), session.localId)) items.push({
      key: 'beside', label: t('split.open'), run: () => { setMenu(null); openBeside(session.localId, button.current) },
    })
    if (canSwap) items.push({
      key: 'swap', label: t('branch.handoff.button'),
      run: () => { setMenu(null); if(session?.tabId && import.meta.env.VITE_CLAUDINEI_TRANSFER!=='0')transfer(session,button.current);else setSwap(true) },
    })
    items.push(...extra.map(a=>({...a,run:()=>{setMenu(null);a.run()}})))
    if(session) items.push({
      key: 'stop', label: t('chat.stopEngine', { engine: label }), danger: true,
      run: () => { setMenu(null); onStop() },
    })
    return items
  }
  return (
    <>
      <button ref={button} className="engine-tab__more" type="button" title={title}
              aria-label={title} aria-haspopup="menu" aria-expanded={!!menu || swap}
              onClick={event => {
                const rect = event.currentTarget.getBoundingClientRect()
                setMenu(menu ? null : { x: rect.left, y: rect.bottom + 6 })
              }}>⋮</button>
      {menu && <ActionPopup {...menu} label={title} groups={[actions()]} minWidth={185}
                            opener={button.current} onClose={() => setMenu(null)} />}
      {swap && session && canSwap && (
        <HandoffMenu projectId={session.projectId} from={session.engine} anchorRef={button}
                     onClose={() => { setSwap(false); button.current?.focus({ preventScroll: true }) }} />
      )}
    </>
  )
}

/**
 * Abas por engine de um projeto — usadas no header do ChatView E na barra do
 * TerminalView, para alternar entre as engines de qualquer visão. Clicar numa
 * aba viva abre a sessão daquela engine (chat, ou a visão do terminal se ela
 * estiver `in_terminal` — o PTY segue vivo ao trocar). A engine parada/sem
 * sessão oferece leitura ou retomada explícita. Dirigido por `store.engines` (sem
 * hardcode de engine — uma 3ª aparece sozinha), filtrado pela lista de motores
 * do terminal (`tabEngines`). No fim, o "+" acrescenta à lista um motor
 * escondido. A aba padrão pode sair da faixa sem perder o vínculo com o motor.
 */
export function EngineTabs({ projectId, activeLocalId }: { projectId: number; activeLocalId: string }) {
  const { t } = useTranslation()
  const [transfer,setTransfer]=useState<{source:SessionInfo;button:HTMLElement|null}>()
  const resumeModel=useResumeModel()
  const directory=useStore(s=>s.tabs[projectId])
  const privatePending=usePrivatePending()
  const admin=useStore(s=>s.me?.isAdmin!==false)
  const create=useStore(s=>s.extraTabs) && admin
  const managed=!!(create || directory?.some(t=>t.extra || t.hidden || t.name!==t.engine))
  const [choice,choose] = useState<{id:string; opener:HTMLButtonElement; x:number; y:number}>()
  const [dialog,show]=useState<TabDialogAction>()
  const [error,fail]=useState('')
  const [shared,setShared]=useState(false)
  const engines = useStore((s) => s.engines)
  const enginesLoaded = useStore((s) => s.enginesLoaded)
  const sessions = useStore((s) => s.sessions)
  const openSession = useStore((s) => s.openSession)
  const openTerminal = useStore((s) => s.openTerminal)
  // Na tela dividida, estas abas trocam a conversa do lado que mostra `activeLocalId`. A do outro lado ganha só o contorno.
  const side = () => { const s = useStore.getState(); return s.beside ? s.beside === activeLocalId : undefined }
  const alongside = useStore((s) => s.beside && (s.beside === activeLocalId ? s.activeLocalId : s.beside))
  const project = useStore((s) => s.projects.find((p) => p.id === projectId))
  const terminalStates = useStore((s) => s.terminalStates)
  const setProjects = useStore((s) => s.setProjects)
  const [startingEngine, setStartingEngine] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [adding, setAdding] = useState<string | null>(null)
  const [addError, setAddError] = useState('')
  const addRef = useRef<HTMLButtonElement>(null)
  // Encerrar é por ENGINE: um terminal pode ter Claude + Codex + Kimi vivos ao
  // mesmo tempo, e derrubar um não pode derrubar os outros.
  const [stopFor, setStopFor] = useState<{ session: SessionInfo; label: string } | null>(null)
  // O "editar" do aviso de nenhum motor instalado abre o formulário do terminal
  // aqui mesmo, o mesmo do ⋮ → Editar.
  const [editOpen, setEditOpen] = useState(false)
  const strip = useRef<HTMLDivElement>(null)
  // Quantas abas estão fora da faixa antes e depois, e se alguma espera você: "1,2,1".
  // Vazio, todas cabem e o aviso não existe.
  const [hiddenTabs, setHiddenTabs] = useState('')
  // O operador rolou a faixa para olhar as outras: a aberta só volta à vista ao trocar de aba.
  const wandering = useRef(false)
  const wander = () => { wandering.current = true }
  const measure = () => {
    const row = strip.current
    if (!row) return
    const shown = row.parentElement!.childElementCount > 1
    const left = row.scrollLeft, right = left + row.clientWidth
    const before: Element[] = [], after: Element[] = []
    for (const e of row.querySelectorAll<HTMLElement>('.engine-tab')) {
      const cut = e.offsetLeft < left - 8 ? before : e.offsetLeft + e.offsetWidth > right + 8 ? after : null
      cut?.push(e)
    }
    // O próprio aviso ocupa lugar: sem ele, as abas caberiam?
    setHiddenTabs(row.scrollWidth <= row.clientWidth + (shown ? EDGE : 0) + 1 ? ''
      : [before.length, after.length, [...before, ...after].some(e => e.classList.contains('engine-tab--waiting')) ? 1 : 0].join())
  }
  const selected = useRef<HTMLDivElement>(null)
  // Os servidores que o motor deixou no ar: consultados depois do "Encerrar"
  // e antes do stopSession. Com algum, a pergunta "Parar também?".
  const [checkingServers, setCheckingServers] = useState(false)
  const [askServers, setAskServers] = useState<{ localId: string; servers: EngineServer[] } | null>(null)
  const [stoppingServers, setStoppingServers] = useState(false)
  // Muda ao cancelar: a consulta que volta depois do Cancelar não encerra nada.
  const stopRun = useRef(0)
  // Desmontado com a consulta em voo, a pergunta já não pode ser exibida; o
  // operador confirmou o encerramento, então ele segue direto.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  // A conversa fica no histórico e a engine pode ser revivida pelo ▶ da aba —
  // encerrar não descarta nada, só libera o processo.
  const endSession = (localId: string) => { void stopSession(localId).catch(() => {}) }

  const confirmStop = async () => {
    if (!stopFor || checkingServers) return
    const { localId, engine } = stopFor.session
    const run = ++stopRun.current
    setCheckingServers(true)
    // Nunca lança: consulta que falha (rede, 403) conta como lista vazia e o
    // encerramento segue como antes.
    const servers = await serversOf(projectId, [engine],...(stopFor.session.tabId?[stopFor.session.tabId]:[]))
    if (stopRun.current !== run) return
    if (!mounted.current) { endSession(localId); return }
    setCheckingServers(false)
    setStopFor(null)
    if (servers.length === 0) endSession(localId)
    else setAskServers({ localId, servers })
  }

  const cancelStop = () => {
    stopRun.current++
    setCheckingServers(false)
    setStopFor(null)
  }

  const answerServers = async (stop: boolean) => {
    if (!askServers || stoppingServers) return
    const { localId, servers } = askServers
    if (stop) {
      setStoppingServers(true)
      await stopAll(projectId, servers)
      setStoppingServers(false)
    }
    setAskServers(null)
    endSession(localId)
  }

  const handleStartEngine = async (engineId: string, tabId?:string) => {
    if (startingEngine) return
    setStartingEngine(tabId ?? engineId)
    const before=useStore.getState(), at=side()
    try {
      const localId = await startOrReviveEngine(projectId, engineId, sessions,tabId)
      const now=useStore.getState()
      if (mounted.current && now.activeLocalId===before.activeLocalId && sameAccess(now.me,before.me) && now.view===before.view)
        // A divisão pode ter mudado na espera (o executor retomado sai do acompanhamento): o lado do clique já não vale.
        openSession(localId, now.beside===before.beside ? at : undefined)
    } catch (err:any) {
      if (!mounted.current || before.activeLocalId!==useStore.getState().activeLocalId || !sameAccess(before.me,useStore.getState().me)) return
      if (err.code==='tab_ambiguous') {
        await refreshChoices(projectId).catch(()=>{})
        if(before.activeLocalId===useStore.getState().activeLocalId) show({kind:'list'})
        return
      }
      if(!resumeModel.recover(err)) fail(err.message)
    } finally {
      setStartingEngine(null)
    }
  }

  // A lista crua, com os ids que esta tela não conhece: gravar sem eles os
  // apagaria do banco.
  const listed = listedOf(project)
  const pending = (engine:string) => {
    const s = terminalStates[progressKey(projectId, engine)]
    return s?.interruption != null || s?.usageLimit != null || (s?.taskResults?.length ?? 0) > 0
      || (s?.wakeRequests?.length ?? 0) > 0
  }
  const visible = tabEngines({
    engines, listed, projectId, sessions, activeLocalId,
    // O aviso de limite de uso conta como o de interrompido: o limite absorve a
    // marca do reinício, e a aba do motor escondido não pode sumir com o aviso aberto.
    // Resultado de tarefa pendente e pedido a um terminal offline também: o aviso
    // vai ao motor que delegou, mesmo fora da lista.
    interrupted: pending,
  })
  // Sem o terminal no store (ainda não carregou), a lista lida seria o padrão,
  // e gravar a partir dela apagaria a verdadeira: o "+" espera o terminal.
  const hidden = project ? hiddenEngines(engines, listed) : []
  // Só a faixa se desloca, sem rolar a conversa nem disputar o gesto de leitura.
  const inView=visible.concat(engines.filter(e=>!visible.includes(e) && directory?.some(t=>t.engine===e.id && t.extra && !t.archived)))
  const allRows = inView.flatMap(e=>{
    const tabs=directory?.filter(tab=>tab.engine===e.id && !tab.archived && (tab.extra || visible.includes(e)))
    return (tabs?.length ? tabs : [undefined]).map(tab=>({
      ...e, tab,label:tab?tabName(tab,e.label):e.label,
      session:sessionForEngine(projectId,e.id,sessions,tab?.tabId),
    }))
  }).sort((a,b)=>managed ? (directory?.indexOf(a.tab!)??0)-(directory?.indexOf(b.tab!)??0) : 0)
  // Uma tarefa que acorda a aba, uma conversa aberta e pendências continuam visíveis.
  const restore = allRows.filter(r=>r.tab?.hidden)
  const shownRows = allRows.filter(r=>!r.tab?.hidden || isLive(r.session) || r.session?.localId===activeLocalId
    || (r.session && isWaitingForYou(r.session)) || (!r.tab.extra && pending(r.id)))
  const rows = shownRows.length ? shownRows : allRows.slice(0,1)
  const waiting = rows.filter(r => r.session && r.session.localId !== activeLocalId && isWaitingForYou(r.session)).length
  const archived = directory?.some(tab => tab.archived) || (admin && restore.length>0)
  const order = rows.map(e => (e.tab?.tabId ?? e.id)+e.label).join(',')
  const activity=rows.map(e=>isLive(e.session)?e.session?.localId:'').join(',')
  useEffect(()=>{
    let live=true
    if(managed) req<{tabId:string;warning?:{code:string}}[]>(tabsUrl(projectId)).then(list=>{
      if(live) setShared(list.some(r=>r.tabId===sessions[activeLocalId]?.tabId && r.warning?.code==='shared_worktree'))
    }).catch(()=>{})
    return ()=>{live=false;setShared(false)}
  },[managed,projectId,activeLocalId,activity])
  const move=async(tab:TabLabel,move:number)=>{
    const neighbor=rows[rows.findIndex(r=>r.tab?.tabId===tab.tabId)+move]?.tab?.tabId
    if(!neighbor)return
    try{await req(tabsUrl(projectId)+'/'+tab.tabId,{method:'PATCH',body:JSON.stringify({move,neighbor})})}
    catch {fail(t('tabs.changed'))}
  }
  // O aviso pode sair e voltar entre duas medições do ResizeObserver.
  // Cada mudança da largura útil precisa revelar também o ⋮ da aba.
  const reveal = () => {
    const row = strip.current
    const tab = selected.current
    if (!row || !tab) return
    const left = tab.offsetLeft
    const right = left + tab.offsetWidth
    if (left < row.scrollLeft || tab.offsetWidth >= row.clientWidth) row.scrollLeft = left
    else if (right > row.scrollLeft + row.clientWidth) row.scrollLeft = right - row.clientWidth + 1
    measure()
  }
  useLayoutEffect(() => {
    const row = strip.current
    const tab = selected.current
    if (!row || !tab) return
    reveal()
    // Uma vizinha que muda de largura empurra a aberta, e ela volta à vista.
    wandering.current = false
    const resize = new ResizeObserver(entries => {
      if (!wandering.current || entries.some(e => e.target === row || e.target === tab)) reveal()
      else measure()
    })
    resize.observe(row)
    for (const e of row.children) resize.observe(e)
    return () => resize.disconnect()
  }, [activeLocalId, order, shared, !!hiddenTabs])
  // Quem passou a esperar muda só a cor do aviso: a faixa fica onde o operador a deixou.
  useLayoutEffect(measure, [waiting])
  // Há para onde levar a conversa: outro motor instalado na lista do terminal.
  const canSwapFrom = (from: string) => engines.some((e) => e.id !== from && e.available !== false && listed.includes(e.id))
  // Nenhum motor da lista do terminal está instalado (um id que o catálogo não
  // conhece também não roda) e nenhuma sessão deste terminal está viva. A aba da
  // conversa aberta na tela continua (o tabEngines a mantém), e o aviso fica ao
  // lado dela; sem aba nenhuma, ele ocupa o lugar das abas. Só vale com o
  // catálogo vindo do servidor: o embutido, usado até o GET /api/engines
  // responder (ou para sempre, se ele falhar), só tem Claude e Codex e não sabe
  // o que está instalado, e o aviso apareceria à toa. Também espera o terminal
  // chegar ao store.
  const noneInstalled = enginesLoaded && !!project
    && !listed.some((id) => engines.some((e) => e.id === id && e.available !== false))
    && !Object.values(sessions).some((s) => s.projectId === projectId && isLive(s))

  const addEngine = async (engineId: string) => {
    if (adding) return
    setAdding(engineId)
    setAddError('')
    try {
      const updated = directory ? await req<import('../types').Project>('/api/projects/'+projectId+'/engines',{
        method:'PATCH',body:JSON.stringify({add:engineId}),
      }) : await setProjectEngines(projectId, [...listed, engineId])
      // O servidor não avisa os outros clientes: quem mudou grava a resposta.
      // Lê o store na hora da resposta, não o do clique, para não desfazer o
      // que chegou enquanto o pedido estava em voo.
      if(!directory) setProjects(useStore.getState().projects.map((p) => (p.id === updated.id ? updated : p)))
      setAddOpen(false)
    } catch (err) {
      setAddError((err as Error).message)
    } finally {
      setAdding(null)
    }
  }

  const switchTo = (s: SessionInfo) => {
    // Sessão aberta no terminal → reabre a VISÃO do terminal (reconecta ao PTY
    // vivo); as demais → o chat. Assim dá pra alternar engines sem encerrar o
    // terminal da outra.
    if (s.status === 'in_terminal') openTerminal(s.localId, side())
    else openSession(s.localId, side())
  }

  const chooseTab = (row:typeof rows[number], opener:HTMLButtonElement) => {
    if (row.session && !isLive(row.session)) {
      const rect=opener.getBoundingClientRect()
      choose({id:row.session.localId,opener,x:rect.left,y:rect.bottom+4})
    } else if (row.session) switchTo(row.session)
    else void handleStartEngine(row.id,row.tab?.tabId)
  }
  const target = choice && rows.find(r=>r.session?.localId===choice.id && !isLive(r.session))
  useEffect(()=>{ if(choice && !target) choose(undefined) },[choice,!!target])

  return (
    <div className={'engine-bar'+(managed?' engine-bar--tabs':'')}>
      {choice && target?.session && <ActionPopup x={choice.x} y={choice.y} minWidth={165}
        opener={choice.opener} label={target.label} onClose={()=>choose(undefined)}
        groups={[[{key:'view',label:t('tabs.viewChat'),run:()=>{
          choose(undefined)
          openSession(choice.id,side())
        }},{key:'resume',label:t('tabs.resume'),off:target.available===false?t('chat.engineNotInstalled'):null,run:()=>{
          choose(undefined)
          void handleStartEngine(target.id,target.tab?.tabId)
        }}]]}/>}
      {transfer && <TransferDialog source={transfer.source} close={()=>{
        transfer.button?.focus({preventScroll:true})
        setTransfer(undefined)
      }}/>}
      {/* A lista abre pelo aviso das abas fora da faixa e, com abas removidas, por dentro do +. Quem não cria abas chega a elas por aqui. */}
      {archived && !create && <button className="engine-tabs__add" title={t('tabs.list')} aria-label={t('tabs.list')} onClick={()=>show({kind:'list'})}>☰</button>}
      <div className="engine-strip">
      <div className="engine-tabs" ref={strip} role="tablist" aria-label={t('session.engine')} onScroll={measure} onWheel={wander} onTouchMove={wander} onKeyDown={e=>{wander();arrowNav(e,['ArrowLeft','ArrowRight'])}}>
        {rows.map((e,index) => {
          const {tab,session:tabSession}=e
          const live = isLive(tabSession)
          const active = tabSession?.localId === activeLocalId
          const canSwap = live && active && (canSwapFrom(e.id) || !!(import.meta.env.VITE_CLAUDINEI_TRANSFER !== '0' && tabSession?.tabId && multi(directory) && rows.length>1))
          const missing = e.available === false && !live
          const state = tabSession ? displayStatusKey(tabSession) : null
          const status = state ? t(`status.${state}` as 'status.in_terminal') : t('sidebar.noSession')
          const hint = missing
            ? `${t('chat.engineNotInstalledHint')}${e.installHint ? ' — ' + e.installHint : ''}`
            : status
          const actions:PopupItem[]=[]
          if(tab && (managed || admin)){
            if(!live && !missing) actions.push({key:'resume',label:t('tabs.resume'),run:()=>void handleStartEngine(e.id,tab.tabId)})
            if(admin){
              actions.push({key:'rename',label:t('tabs.rename'),run:()=>show({kind:'rename',tab})})
              if(index) actions.push({key:'left',label:t('tabs.left'),run:()=>void move(tab,-1)})
              if(index<rows.length-1) actions.push({key:'right',label:t('tabs.right'),run:()=>void move(tab,1)})
              if(!live && !tab.hidden && (tab.extra || rows.length>1)) actions.push({key:'remove',danger:true,label:t('tabs.remove'),run:()=>show({kind:'remove',tab})})
            }
          }
          return (
            <div key={tab?.tabId ?? e.id} ref={active ? selected : undefined} className={`engine-tab${active ? ' active' : tabSession && tabSession.localId === alongside ? ' engine-tab--alongside' : ''}${tabSession && isWaitingForYou(tabSession) ? ' engine-tab--waiting' : ''}`}>
              <button type="button" className="engine-tab__main" role="tab" data-nav="" aria-selected={active}
                      title={missing ? undefined : hint} disabled={!tabSession && (!managed || missing)}
                      aria-haspopup={tabSession && !live?'menu':undefined}
                      aria-expanded={tabSession && !live?choice?.id===tabSession.localId:undefined}
                      onClick={event => { if (active) reveal(); chooseTab(e,event.currentTarget) }}>
                <span className="engine-tab__name">
                  <EngineIcon className="engine-tab__icon" icon={e.icon} />
                  {admin && tabSession?.generation && privatePending[tabSession.localId]===tabSession.generation &&
                    <strong title={t('privateCard.title')} aria-label={t('privateCard.title')}>1</strong>}
                  <span className="engine-tab__label">{e.label}</span>
                </span>
                <span className="engine-tab__info">
                  {missing ? <span className="engine-tab__missing" title={hint}>{t('chat.engineNotInstalled')}</span> : (
                    <>
                      <span className={tabSession ? dotClassOf(tabSession) : 'status-dot status-none'} />
                      <span className="engine-tab__status" aria-label={status}>
                        {state ? t(`tabStatus.${state}` as 'tabStatus.idle') : status}
                      </span>
                    </>
                  )}
                  {tabSession && <ContextMeter session={tabSession} />}
                </span>
              </button>
              {(live || actions.length>0) && (
                <EngineActions transfer={(source,button)=>setTransfer({source,button})} extra={actions} key={(tabSession?.localId ?? '') + ':' + canSwap} session={live?tabSession:undefined} label={e.label}
                               canSwap={canSwap}
                               onStop={() => tabSession && setStopFor({ session: tabSession, label: e.label })} />
              )}
              {!managed && !live && !missing && (
                <button
                  type="button"
                  className="engine-tab__play"
                  title={t('chat.startEngine', { engine: e.label })}
                  disabled={startingEngine === e.id}
                  onClick={() => handleStartEngine(e.id)}
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 4.5v15a1 1 0 0 0 1.52.86l12.2-7.5a1 1 0 0 0 0-1.72L7.52 3.64A1 1 0 0 0 6 4.5Z" /></svg>
                </button>
              )}
            </div>
          )
        })}
        {noneInstalled && (
          <div className="engine-tabs__none">
            {t('session.noEngineInstalled')} —{' '}
            <button type="button" className="engine-tabs__none-edit" onClick={() => setEditOpen(true)}>
              {t('session.noEngineEdit')}
            </button>
          </div>
        )}
      </div>
      {hiddenTabs && (() => {
        const [before, after, calls] = hiddenTabs.split(',').map(Number)
        const title = [t('tabs.list'), t('sidebar.showMore', { count: before + after }), calls && waiting > 0 && t('tabs.waiting', { count: waiting })].filter(Boolean).join(' · ')
        return <button type="button" title={title} aria-label={title} aria-haspopup="dialog"
          className={`engine-tabs__edge${calls ? ' engine-tabs__edge--waiting' : ''}`} onClick={() => show({ kind: 'list' })}>
          {before > 0 && '‹'}{before + after}{after > 0 && '›'}</button>
      })()}
      </div>
      {resumeModel.dialog}
      {dialog && <TabDialog key={dialog.kind} action={dialog} close={()=>show(undefined)} projectId={projectId} start={handleStartEngine}
        onList={archived || hidden.length>0 ? ()=>show({kind:'list'}) : undefined}>
        {create && engines.some(e=>e.available!==false) && <button onClick={()=>show({kind:'create'})}>+ {t('tabs.create')}</button>}
        {shared && <small>{t('tabs.shared')}</small>}
        {rows.map(e=>{
          const selected=e.session?.localId===activeLocalId
          return <button key={e.tab?.tabId ?? e.id} className="tab-choice ghost" aria-current={selected}
            disabled={!e.session && e.available===false}
            onClick={event=>{chooseTab(e,event.currentTarget);show(undefined)}}>
            <span>{e.label} · {engines.find(m=>m.id===e.id)?.label}</span>
            <small>{selected?'✓ '+t('tabs.current')+' · ':''}{e.session?t(`status.${displayStatusKey(e.session)}` as 'status.idle'):t('sidebar.noSession')}</small>
          </button>
        })}
        {admin && restore.map(({tab,label})=>tab && <button key={'restore-'+tab.tabId} className="ghost"
          onClick={async()=>{
            try {
              await req(tabsUrl(projectId)+'/'+tab.tabId,{method:'PATCH',body:JSON.stringify({hidden:false})})
              show(undefined)
            } catch { setAddError(t('tabs.changed')) }
          }}>{t('tabs.restore')} · {label}</button>)}
        {hidden.filter(e=>e.available!==false).map(e=><button key={e.id} className="ghost" onClick={()=>void addEngine(e.id)}>+ {e.label}</button>)}
        {addError && <p role="alert">{addError}</p>}
        <small>{t('tabs.standard')}</small>
        {directory?.filter(t=>t.archived).map(tab=><button key={tab.tabId} className="ghost" onClick={()=>show({kind:'archive',tab})}>{t('tabs.archive')} · {tab.name}</button>)}
      </TabDialog>}
      {shared && <button className="tab-warning ghost" title={t('tabs.shared')} aria-label={t('tabs.shared')} onClick={()=>show({kind:'list'})}>⚠</button>}
      {error && <ConfirmDialog title={t('tabs.list')} message={error} confirmLabel="OK" onClose={()=>fail('')} onConfirm={()=>fail('')}/>}
      {((create && engines.some(e=>e.available!==false)) || hidden.length > 0) && (
        <button
          ref={addRef}
          type="button"
          className="engine-tabs__add"
          title={t(create?'tabs.create':'chat.addEngine')}
          aria-label={t(create?'tabs.create':'chat.addEngine')}
          aria-haspopup="menu"
          aria-expanded={addOpen}
          onClick={() => { if(create) show({kind:'create'}); else {setAddError(''); setAddOpen(true)} }}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4"
               strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14" /><path d="M5 12h14" />
          </svg>
        </button>
      )}
      {addOpen && hidden.length > 0 && createPortal(
        // Mesmo padrão dos menus `.sess-pop`: o clique fora fecha, e nada anima.
        <div className="sess-pop__overlay" onClick={() => setAddOpen(false)}>
          <ViewportPopover x={0} y={0} minWidth={190} anchorRef={addRef}>
            <div className="sess-pop__eyebrow">{t('chat.addEngine')}</div>
            {hidden.map((e) => {
              const missing = e.available === false
              return (
                <div
                  key={e.id}
                  className={`sess-pop__item${adding || missing ? ' sess-pop__item--disabled' : ''}`}
                  // Não instalada aparece, mas desabilitada como no EnginePickerMenu:
                  // acrescentá-la daqui não daria aba nenhuma, e o clique pareceria
                  // não fazer nada. Quem quiser deixá-la na lista usa a edição do terminal.
                  title={missing ? `${t('chat.engineNotInstalledHint')}${e.installHint ? ` — ${e.installHint}` : ''}` : undefined}
                  aria-disabled={missing || undefined}
                  onClick={missing ? undefined : () => { void addEngine(e.id) }}
                >
                  <EngineIcon icon={e.icon} /><span className="engine-add__label">{e.label}</span>
                  {missing && <span className="engine-picker__missing">{t('chat.engineNotInstalled')}</span>}
                </div>
              )
            })}
            {addError && <div className="sess-pop__error" role="alert">{addError}</div>}
            <div className="sess-pop__hint">{t('chat.addEngineHint')}</div>
          </ViewportPopover>
        </div>,
        document.body,
      )}
      {editOpen && project && <NewProjectModal editProject={project} onClose={() => setEditOpen(false)} />}
      {stopFor && (
        <ConfirmDialog
          title={t('chat.stopEngineTitle', { engine: stopFor.label })}
          // O aviso do turno perdido só aparece quando há turno: fora disso
          // encerrar é inócuo, e um alerta constante ensina a ignorar o diálogo.
          message={stopFor.session.status === 'working'
            ? `${t('chat.stopEngineWorking')}\n\n${t('chat.stopEngineMsg')}`
            : t('chat.stopEngineMsg')}
          confirmLabel={t('chat.stopEngineConfirm')}
          confirmDisabled={checkingServers}
          onConfirm={() => void confirmStop()}
          onClose={cancelStop}
        />
      )}
      {askServers && (
        <StopServersDialog servers={askServers.servers} mode="end" busy={stoppingServers}
                           onChoose={(stop) => void answerServers(stop)} onCancel={() => setAskServers(null)} />
      )}
    </div>
  )
}
