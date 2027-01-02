import { useTemporaryText } from '../temporaryText'
import { isBackgroundOnly } from '../../../shared/background-tasks'
import { InTerminal, PrivateCards, TerminalView, useVisibleItems, LIST_COMPONENTS, useChatRenderer, useVisibleRead, type ListContext } from './ChatView'
import { ChatHeader, SplitTools } from './ChatHeader'
import { PaneContext } from '../pane'
import { RightColumn } from '../browser/RightColumn'
import { ChatLogin } from '../browser/BrowserButton'
import { useChatLayoutClass } from '../browser/columnStore'
import { useSideRead } from '../branch/sideStore'
import { useMarksSync } from '../marks/useMarks'
import { useChatRows } from '../chat/useChatRows'
import { PermissionCard } from './PermissionCard'
import { QuestionPanel } from './QuestionPanel'
import {ChatDock} from './ChatDock'
import {useTabLine} from '../tabDirectory'
import { QueuePanel } from './QueuePanel'
import { GoalNotice } from './GoalNotice'
import { ReauthBanner } from './ReauthBanner'
import { UsageLimitNotice } from './UsageLimitNotice'
import { ModelNotice } from './ModelNotice'
import { SLACK } from '../scrollFollow'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso'
import { useTranslation } from 'react-i18next'
import { closeSplit, conversationTitle, selectSide, splitBar, useStore } from '../store'
import { matchShortcut } from '../shortcuts/active'
import type { ChatItem, SearchHit } from '../types'
import { reviveSession, fetchHistoryWindow, searchHistory } from '../api'
import { loadHistoryTail } from '../chat/loadTail'
import { loadOlderPage } from '../chat/olderPages'
import { nodeKey, useFirstItemIndex } from '../chat/nodes'
import { visitKey, visitModel } from '../chat/visitModel'
import { useSelectionMenu } from '../chat/useSelectionMenu'
import { ExecutorCompose } from './ExecutorPanel'
import { ChatInput } from './ChatInput'
import { MessageBlock } from './MessageBlock'
import { SelectionMenu, chatInputDisabled } from './SelectionMenu'
import { SelectionBar } from './SelectionBar'

const ratioKey = 'claudinei:splitRatio'
const clamp = (v: number) => Math.max(30, Math.min(70, v))

// A busca secundária nunca instala uma visita na conversa principal. A prévia
// usa a mesma referência da busca e no máximo uma janela de histórico.
function Search({ id, close }: { id: string; close(): void }) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  useTemporaryText('search', !!query)
  const [hits, setHits] = useState<SearchHit[]>([])
  const [index, select] = useState(0)
  const [more, setMore] = useState<number>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [preview, show] = useState<ChatItem>()
  const current = hits[index]
  const request = useRef<AbortController>()
  useEffect(() => {
    const ctrl = new AbortController()
    request.current = ctrl
    setHits([]); select(0); setMore(undefined); setError(false)
    setBusy(!!query.trim())
    const timer = query.trim() && setTimeout(() => void search(ctrl.signal), 250)
    return () => { if (timer) clearTimeout(timer); ctrl.abort() }
  }, [query])
  async function search(signal: AbortSignal, before?: number) {
    setBusy(true)
    try {
      const result = await searchHistory(id, query.trim(), false, before, signal)
      if (signal.aborted) return
      const { generation, unit, engineSessionId } = result
      setHits(result.hits.map(hit => ({ generation, unit, engineSessionId, ...hit })))
      select(0)
      setMore(result.atStart || result.before === before ? undefined : result.before)
    } catch { if (!signal.aborted) setError(true) }
    finally { if (!signal.aborted) setBusy(false) }
  }
  useEffect(() => {
    show(undefined)
    const s = useStore.getState().sessions[id]
    if (!current || !s?.engineSessionId || (current.engineSessionId && s.engineSessionId !== current.engineSessionId)) return
    const ac = new AbortController()
    const params = new URLSearchParams({engine:s.engine, engineSessionId:s.engineSessionId, field:current.field, pos:String(current.pos)})
    for (const k of ['eventIndex','blockIndex','unit','generation','toolUseId'] as const) {
      if (current[k] != null) params.set(k, String(current[k]))
    }
    void fetchHistoryWindow(id, params, ac.signal).then(page => {
      if (ac.signal.aborted || page.status !== 'ok') return
      const model = visitModel([page])
      const key = visitKey(model, current)
      show(model.items.find(item => item.key === key))
    }).catch(() => {}) // O trecho do resultado continua disponível em servidor antigo.
    return () => ac.abort()
  }, [current,id])
  const move = (d:number) => { if (hits.length) select((index + hits.length + d) % hits.length) }
  return <div className="split-search" onKeyDown={e => {
    if (e.key === 'Escape') close()
    if (e.key === 'Enter') move(e.shiftKey ? -1 : 1)
  }}>
    <input autoFocus type="search" value={query} onChange={e => setQuery(e.target.value)} aria-label={t('find.placeholder')} placeholder={t('find.placeholder')} />
    <span>{busy ? '…' : error ? t('find.stalled') : current ? t('find.count',{i:index+1,n:hits.length}) : query.trim() && t('find.none')}</span>
    <button className="ghost" disabled={!current} aria-label={t('find.newer')} onClick={()=>move(-1)}>↑</button>
    <button className="ghost" disabled={!current} aria-label={t('find.older')} onClick={()=>move(1)}>↓</button>
    <button className="ghost" aria-label={t('common.close')} onClick={close}>×</button>
    {more != null && <button className="ghost" disabled={busy} onClick={()=>void search(request.current!.signal, more)}>{t('find.more')}</button>}
    {current && <div className="split-preview">{preview ? <MessageBlock currentLocalId={id} item={preview}/> : current.snippet}</div>}
  </div>
}

function Feed({id, jump}: {id:string; jump:React.MutableRefObject<()=>void>}) {
  const list = useRef<VirtuosoHandle|null>(null)
  const scroller = useRef<HTMLElement | null>(null)
  const [following,follow]=useState(true)
  const bottom=useRef(true)
  const release=useCallback(()=>{bottom.current=false;follow(false)},[])
  const end=useCallback(()=>{
    bottom.current=true
    follow(true)
    list.current?.scrollToIndex({index:'LAST',align:'end'})
  },[])
  useLayoutEffect(()=>{
    jump.current=()=>requestAnimationFrame(end)
    return ()=>{jump.current=()=>{}}
  },[jump,end])
  const {t} = useTranslation()
  const session = useStore(s=>s.sessions[id])
  const items = useVisibleItems(id)
  const cursor = useStore(s=>s.historyCursor[id])
  const streaming = useStore(s=>s.hiddenChatId!==id&&!!s.streaming[id])
  const {rows:nodes,space,selected}=useChatRows(items,session,following,scroller,list)
  const renderNode=useChatRenderer(nodes,items,session,!cursor||cursor.atStart,release)
  const loaded = useStore(s=>s.historyLoadedFor[id])
  const key = session?.engineSessionId ?? (session && ['starting','stopped'].includes(session.status) ? '(preview)' : undefined)
  useEffect(()=>{
    if (!key || loaded === key || selected) return
    void loadHistoryTail(id, key, page=>{
      const s = useStore.getState()
      if (page.events.length || key !== '(preview)') s.setHistoryTail(id,page,key)
      s.markHistoryLoaded(id,key)
    }).catch(()=>{})
  },[id,key,loaded,selected,session?.generation,session?.status])
  const wrapper=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    const el=wrapper.current
    el?.addEventListener('claudinei:result-end',end)
    return ()=>el?.removeEventListener('claudinei:result-end',end)
  },[end])
  const first = useFirstItemIndex(id,nodes)
  const sel = useSelectionMenu(scroller,id)
  const context=useMemo<ListContext>(()=>({
    localId:id,status:session.status,items,backgroundTasks:session.backgroundTasks,backgroundOnly:isBackgroundOnly(session),
    compactingSince:session.compactingSince,hasStreaming:streaming,space,
    edge:cursor?(cursor.atStart?'start':'more'):null,
    onLoadOlder:()=>void loadOlderPage(id),
    onFooterGrow:grew=>{
      const el=scroller.current
      if(bottom.current && el && el.scrollHeight-el.clientHeight-el.scrollTop<=grew+SLACK)el.scrollTop=el.scrollHeight
    }
  }),[id,session,items,streaming,space,cursor])
  return <div className="chat-scroll-wrap" data-window-for={id} ref={wrapper}>
    {sel.menu && <SelectionMenu state={sel.menu} localId={id} onClose={sel.close}/>}
    {sel.bar && <SelectionBar state={sel.bar} localId={id} onClose={sel.closeBar} onMore={sel.open}/>}
    <Virtuoso ref={list} data={nodes} firstItemIndex={first} context={context} components={LIST_COMPONENTS}
      className="chat-scroll" scrollerRef={el=>{scroller.current=el instanceof HTMLElement ? el : null}}
      initialTopMostItemIndex={{index:'LAST',align:'end'}} followOutput={following?'auto':false}
      atBottomThreshold={SLACK} alignToBottom={space>0}
      atBottomStateChange={at=>{bottom.current=at;follow(at)}}
      totalListHeightChanged={()=>{ if (bottom.current) list.current?.autoscrollToBottom() }}
      computeItemKey={(_,node)=>nodeKey(node)} itemContent={renderNode}/>
    {!following&&<button className="chat-tofoot" onClick={end}>{t('chat.toFoot')}</button>}
  </div>
}

function Resume({id,detail}:{id:string;detail?:string}){
  const {t}=useTranslation()
  const [busy,setBusy]=useState(false)
  const [error,fail]=useState('')
  return <div className="notice-info">
    <span>{error||detail}</span>
    <button disabled={busy} onClick={async()=>{
      setBusy(true)
      try{await reviveSession(id)}catch(e){fail((e as Error).message)}finally{setBusy(false)}
    }}>{t('tabs.resume')}</button>
  </div>
}

/** A moldura da tela dividida: o que fica em cima, a divisória e a segunda conversa. */
export default function ParallelChat({id}:{id:string}) {
  const {t} = useTranslation()
  const primaryId = useStore(s=>s.activeLocalId)
  const title = useStore(s=>conversationTitle(s,id))
  // Com o mesmo terminal dos dois lados, só a aba diz qual é qual, e o nome dele ocuparia o lugar dela.
  const same = useStore(s=>!!s.activeLocalId && s.sessions[s.activeLocalId]?.projectId===s.sessions[id]?.projectId)
  const names = [useTabLine(primaryId), useTabLine(id)], full = useStore(s=>s.activeLocalId ? conversationTitle(s,s.activeLocalId) : '')
  const primary = same ? names[0] : full, secondary = same ? names[1] : title
  const mode = useStore(s=>splitBar(s) ?? 'names')
  const swapped = useStore(s=>!!s.splitSwapped)
  const right = useStore(s=>!!s.besideFocused)
  const handle = useRef<HTMLDivElement>(null)
  const [width,setWidth] = useState(()=>{
    try { return clamp(Number(localStorage.getItem(ratioKey)) || 50) } catch { return 50 }
  })
  // O lado em que se clica ou digita é o selecionado, também ao clicar num texto, que não recebe foco.
  useLayoutEffect(()=>{
    const main=handle.current!.parentElement!
    const pick = (e:Event) => {
      // Trocar os lados e fechar são da divisão inteira, e não do lado em que os botões estão.
      if (!(e.target instanceof Element) || e.target.closest('.split-tool')) return
      const second = !!e.target.closest('.parallel-chat')
      if ((second || e.target.closest('.chat-layout')) && !!useStore.getState().besideFocused!==second) useStore.setState({besideFocused:second})
    }
    main.addEventListener('focusin',pick)
    main.addEventListener('pointerdown',pick)
    main.classList.add('main--split')
    useStore.setState({splitReady:true})
    return () => {
      main.removeEventListener('focusin',pick)
      main.removeEventListener('pointerdown',pick)
      useStore.setState({splitReady:false,hiddenChatId:undefined})
      main.classList.remove('main--split','split-swapped','split-secondary')
      main.style.removeProperty('--split-ratio')
    }
  },[])
  useLayoutEffect(()=>{
    const main = handle.current!.parentElement!
    main.style.setProperty('--split-ratio',width+'%')
    main.classList.toggle('split-swapped',swapped)
    main.classList.toggle('split-secondary',right)
  },[width,right,swapped])
  // O mesmo limite da container query. As duas conversas continuam recebendo
  // dados. Só a lista que está à vista acompanha os fragmentos.
  useLayoutEffect(()=>{
    const main=handle.current!.parentElement!
    function sync(){
      const width=main.clientWidth
      const hiddenChatId=width>0&&width<860?(right?primaryId:id):undefined
      if(useStore.getState().hiddenChatId!==hiddenChatId)useStore.setState({hiddenChatId})
    }
    sync()
    const observer=typeof ResizeObserver!=='undefined'?new ResizeObserver(sync):null
    observer?.observe(main)
    return ()=>observer?.disconnect()
  },[primaryId,id,right])
  function resize(value:number) {
    const pct=clamp(Math.round(value))
    setWidth(pct)
    try { localStorage.setItem(ratioKey,String(pct)) } catch { /* só nesta janela */ }
  }
  const button = (second:boolean) => <button type="button" className="ghost split-name" key={String(second)}
    data-secondary={second} aria-pressed={right===second} onClick={()=>selectSide(second)}>{second ? secondary : primary}</button>
  return <>
    {mode==='shared' && <div className="split-bar chat-header" key="shared" onKeyDown={e=>e.stopPropagation()}>
      {/* Quem preenche é a conversa principal (ChatView), que tem o menu e a última entrega. */}
      <div id="split-shared"/><SplitTools/>
    </div>}
    {mode==='names' && <div className="split-bar split-bar--names" key="names" onKeyDown={e=>e.stopPropagation()}>
      {button(swapped)}{button(!swapped)}<SplitTools/>
    </div>}
    <div ref={handle} className="split-handle" role="separator" aria-orientation="vertical" aria-label={t('split.width')} tabIndex={0}
      aria-valuemin={30} aria-valuemax={70} aria-valuenow={width}
      onKeyDown={e=>{e.stopPropagation(); if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();resize(width+(e.key==='ArrowRight'?2:-2))}}}
      onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={e=>{
        if(!e.currentTarget.hasPointerCapture(e.pointerId)) return
        const r=e.currentTarget.parentElement!.getBoundingClientRect()
        resize(100*(e.clientX-r.left)/r.width)
      }}/>
    <PaneContext.Provider value={id}><Second id={id} title={title}/></PaneContext.Provider>
  </>
}

/** A segunda conversa, com cabeçalho, coluna da direita e Terminal Raw próprios. */
function Second({id,title}:{id:string;title:string}) {
  const executor=useStore(s=>s.executorPanel)
  const session = useStore(s=>s.sessions[id])
  const project = useStore(s=>s.projects.find(p=>p.id===session?.projectId))
  const raw = useStore(s=>!!s.rawIds?.includes(id))
  const admin = useStore(s=>s.me?.isAdmin)
  const from = useTabLine(id)
  const [searching,setSearch] = useState('')
  const panel = useRef<HTMLDivElement>(null)
  const jump=useRef(()=>{})
  const projectId=session?.projectId ?? 0, engine=session?.engine ?? ''
  const layout=useChatLayoutClass(projectId,engine)
  useVisibleRead(session,panel)
  useSideRead(projectId,engine)
  useMarksSync(projectId,engine)
  const find=searching===id
  useEffect(()=>{
    if(find||raw)return
    const frame=requestAnimationFrame(()=>panel.current?.querySelector<HTMLElement>('.chat-compose__area:not(:disabled),.notice-info button')?.focus({preventScroll:true}))
    return ()=>cancelAnimationFrame(frame)
  },[find,id,raw,executor?.attempt])
  if(!session||!project)return null
  return <div ref={panel} className={'parallel-chat '+layout}>
    <section className="chat-main" aria-label={title} onKeyDown={e=>{
      if (matchShortcut(e.nativeEvent,'chat.voice') && (e.target as Element).matches('textarea')) return
      // Os do app inteiro (Zen, Navegador) valem também daqui.
      if (matchShortcut(e.nativeEvent,'view.browser')||matchShortcut(e.nativeEvent,'view.zen')) return
      e.stopPropagation()
      if (raw) return
      if (executor && !find && e.key==='Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing &&
        !(e.target as HTMLElement).closest('.qpanel,.pcard,.queue-panel,.paste-review,[role="dialog"]')){
        e.preventDefault()
        closeSplit()
        return
      }
      if (matchShortcut(e.nativeEvent,'chat.find')&&!e.defaultPrevented&&panel.current?.contains(e.target as Node)&&
        !(e.target as Element).closest('.qpanel,.pcard,.paste-review,.queue-panel,.split-search')){
        e.preventDefault()
        setSearch(id)
      }
    }}>
      <ChatHeader project={project} session={session} onFind={raw?undefined:()=>setSearch(find?'':id)}/>
      {raw ? <TerminalView key={id} localId={id}/> : <>
      {find && <Search key={JSON.stringify([session.generation,session.engineSessionId])} id={id} close={()=>setSearch('')}/>}
      <Feed key={'lista:'+id} id={id} jump={jump}/>
      <ChatDock>
        {session.pendingQuestion && <QuestionPanel localId={id} pending={session.pendingQuestion} from={from}/>}
        {[...session.pendingPermissions??[]].sort((a,b)=>a.createdAt-b.createdAt).map(p=>
          <PermissionCard key={p.requestId} localId={id} pending={p} from={from}/>)}
        <PanelCard id={id}/>
        {admin&&<ChatLogin projectId={projectId} engine={engine} tabId={session.extraTab?session.tabId:undefined}/>}
        <ReauthBanner localId={id} expired={session.authExpired}/>
        <UsageLimitNotice projectId={projectId} engine={engine} localId={id}/>
        {/* Quem respondeu não é o modelo escolhido. */}
        <ModelNotice session={session} />
        <GoalNotice projectId={projectId} engine={engine} localId={id} sessionStatus={session.status}/>
        <QueuePanel projectId={projectId} engine={engine} tabId={session.tabId} extraTab={session.extraTab}/>
        {['dead','stopped'].includes(session.status)&&<Resume key={id} id={id} detail={session.detail}/>}
      </ChatDock>
      {session.status==='in_terminal' ? <InTerminal localId={id}/> : executor?<ExecutorCompose key={executor.attempt} session={session} panel={executor}/>:
        <ChatInput key={'campo:'+id} parallel onSent={()=>jump.current()} localId={id} disabled={chatInputDisabled(session.status)}/>}
      </>}
    </section>
    <RightColumn projectId={projectId} engine={engine} localId={id} sessionStatus={session.status}/>
  </div>
}

function PanelCard({id}:{id:string}){
  const owner=useStore(s=>s.me?.isAdmin&&s.me.id)
  const session=useStore(s=>s.sessions[id])
  return owner && session?.generation?<PrivateCards key={JSON.stringify([owner,id,session.generation])} session={session}/>:null
}
