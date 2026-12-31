import { createContext, useContext, type ReactNode, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso'
import { useStore } from '../store'
import { closeVisit, extendVisit, useVisit, type Visit } from '../chat/historyVisit'
import { rowContains, type VisitRow } from '../chat/visitModel'
import { foldsToOpen } from '../chat/find'
import { VisitFolds } from '../chat/folds'
import { chatUserScroll } from '../chat/listHandle'
import { stepFind } from '../chat/findRun'
import { ActionGroup } from './ActionGroup'
import { dayLabel, isTime } from '../chat/times'
import { DayLine } from './MessageTime'
import { MessageBlock, VisitOccurrence } from './MessageBlock'

function sizeLabel(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  return bytes < 1048576 ? Math.ceil(bytes / 1024) + ' KiB' : (bytes / 1048576).toFixed(1) + ' MiB'
}

export interface VisitNavigation {
  before?:()=>void
  after?:()=>void
  header:ReactNode
  highlight?: {key:string; offset:number; match:string; content:ReactNode}
}
function FoundMessage({hit, children}:{hit:NonNullable<VisitNavigation['highlight']>; children:ReactNode}) {
  const root = useRef<HTMLDivElement>(null)
  const [excerpt, setExcerpt] = useState(false)
  useLayoutEffect(() => {
    setExcerpt(!root.current?.querySelector('mark[data-occurrence]'))
  }, [hit])
  return <>
    {excerpt && hit.content}
    <div ref={root} className={excerpt ? undefined : 'wide-passage wide-inline'}>
      <VisitOccurrence.Provider value={hit}>{children}</VisitOccurrence.Provider>
    </div>
  </>
}
const Navigation=createContext<VisitNavigation|null>(null)

function VisitEdge({ back }: { back: boolean }) {
  const { t } = useTranslation()
  const v = useVisit(s => s.visit)
  const busy = useVisit(s => !!s.pending)
  const cursor = useStore(s => v && s.historyCursor[v.localId]?.before)
  const nav=useContext(Navigation)
  if(nav){
    const load=back?nav.before:nav.after
    return <div className="visit-edge" data-selection-gap="">
      {load?<button className="ghost" onClick={load}>{t(back?'visit.before':'visit.after')}</button>
        :back?t('chat.startOfConversation'):null}
    </div>
  }
  if (!v) return null
  const edge = back ? v.pages[0] : v.pages[v.pages.length - 1]
  const pos = back ? edge.previous : edge.next
  const live = !back && (pos === null || (cursor != null && pos >= cursor))
  return <div className="visit-edge" data-selection-gap="">
    {live ? <button className="ghost" onClick={closeVisit}>{t('visit.live')}</button>
      : pos === null ? t('chat.startOfConversation')
      : <>{t(edge.reason === 'read_limit' ? 'visit.limit' : 'visit.gap')}<button className="ghost" disabled={busy}
          onClick={() => void extendVisit(back ? 'before' : 'after')}>{t(back ? 'visit.before' : 'visit.after')}</button></>}
  </div>
}
const components = { Header: () => <VisitEdge back />, Footer: () => <VisitEdge back={false} /> }

function VisitCount() {
  const { t } = useTranslation()
  const count = useVisit(s => s.newMessages)
  return <button type="button" className="ghost visit-return" onClick={closeVisit}>
    {t('visit.live')}{count > 0 && ' · ' + t('visit.new', { count })}
  </button>
}

export function VisitNotice() {
  const { t } = useTranslation()
  const notice = useVisit(s => s.notice)
  const pending = useVisit(s => s.pending)
  if (!notice && !pending) return null
  return <div className="visit-edge visit-notice" role="status">
    {notice ? t(`visit.${notice}`) : t('visit.loading')}
    {notice && <button className="ghost" aria-label={t('common.close')} onClick={() => useVisit.setState({ notice: null })}>×</button>}
  </div>
}

const rowKey = (_index: number, row: VisitRow) => row.key

export const HistoryVisit = memo(function HistoryVisit({ visit, paint, scroller, navigation }: {
  navigation?: VisitNavigation
  visit: Visit
  paint(): void
  scroller: MutableRefObject<HTMLElement | null>
}) {
  const { t, i18n } = useTranslation()
  const { localId, model, focus } = visit
  const at = model.items.find(item => item.key === focus.key)?.at
  const root = useRef<HTMLDivElement>(null)
  const setScroller = useCallback((el: HTMLElement | Window | null) => {
    scroller.current = el instanceof HTMLElement ? el : null
  }, [scroller])
  const list = useRef<VirtuosoHandle>(null)
  const index = model.rows.findIndex(row => rowContains(row, focus.key))
  const [custom, setCustom] = useState<{ focus: Visit['focus']; open: Set<string> }>()
  const folds = useMemo(() => {
    const nodes = model.rows.flatMap(r => r.kind === 'message' ? [r.node] : [])
    const open = custom?.focus === focus ? custom.open : new Set(foldsToOpen(nodes, model.items, focus.key, focus.field))
    return { open, readOnly:!!navigation, toggle(ids: string[], value: boolean) {
      const next = new Set(open)
      if (value) next.add(ids[0])
      else for (const id of ids) next.delete(id)
      setCustom({ focus, open: next })
    } }
  }, [model, focus, custom, !!navigation])
  const renderRow = useCallback((_i: number, row: VisitRow) => {
    const selected = rowContains(row, focus.key)
    const highlight=navigation?.highlight
    const match=highlight&&rowContains(row,highlight.key)?highlight.content:null
    const inline = match && row.kind==='message' && row.node.kind==='item' &&
      (row.node.item.kind==='user_text'||row.node.item.kind==='assistant_text')
    return <div className={'chat-entry chat-scroll__inner' + (selected ? ' visit-target' : '')}
        data-key={row.key} tabIndex={selected ? -1 : undefined}>
      {row.kind === 'message' && row.day !== undefined && <DayLine at={row.day} />}
      {!inline && match}
      {row.kind === 'gap' ? <div className="visit-omitted" data-selection-gap="">
        {row.bytes !== undefined ? t('visit.line', { size: sizeLabel(row.bytes) }) : t('visit.group', { count: row.count })}
        {row.excerpt && <pre>{row.excerpt}…</pre>}
      </div> : row.kind === 'orphan' ? <div className="visit-omitted">
        {t('visit.orphan')}<pre>{row.result}</pre>
      </div> : row.node.kind === 'group' ? <ActionGroup items={row.node.items} currentLocalId={localId} />
        : inline && highlight ? <FoundMessage hit={highlight}><MessageBlock item={row.node.item} currentLocalId={localId} /></FoundMessage>
        : <MessageBlock item={row.node.item} currentLocalId={localId} />}
    </div>
  }, [focus, localId, t, navigation?.highlight])

  // A lista mede primeiro a posição da linha. Só então o bloco interno
  // (possivelmente em um grupo grande) pode receber foco e ser centralizado.
  useLayoutEffect(() => {
    let frame = 0
    let attempts = 0
    const gestures = chatUserScroll.n
    const align = focus.align ?? 'center'
    if (index >= 0) list.current?.scrollToIndex({ index, align })
    const locate = () => {
      if (gestures !== chatUserScroll.n) return
      const entry = root.current?.querySelector<HTMLElement>('.visit-target')
      if (index >= 0 && (!entry || getComputedStyle(entry).visibility === 'hidden') && attempts++ < 40) {
        frame = requestAnimationFrame(locate)
        return
      }
      const block = entry?.querySelector<HTMLElement>("mark") ?? entry?.querySelector<HTMLElement>(`[data-message-key="${focus.key}"]`) ?? entry ?? root.current
      if (!block) return
      block.tabIndex = -1
      block.focus({ preventScroll: true })
      if (document.activeElement !== block && attempts++ < 40) {
        frame = requestAnimationFrame(locate)
        return
      }
      block.scrollIntoView?.({ block: align, inline: 'nearest' })
      paint()
    }
    frame = requestAnimationFrame(locate)
    return () => cancelAnimationFrame(frame)
  }, [focus, index, paint])
  useEffect(() => { paint() }, [folds, paint])
  const gesture = () => { chatUserScroll.n++ }
  return <div className="history-visit" ref={root} tabIndex={-1} onWheel={gesture} onTouchMove={gesture}
    onKeyDown={e => {
      if (navigation || e.key !== 'Enter' || e.defaultPrevented || e.nativeEvent.isComposing ||
        (e.target as HTMLElement).closest('button,a,input,textarea,select,[contenteditable]') || !useStore.getState().find) return
      e.preventDefault()
      stepFind(e.shiftKey ? -1 : 1)
    }}>
    <div className="visit-banner">{navigation?navigation.header:<>
      <span role="status">{t('visit.banner')}{isTime(at) && ' · ' + dayLabel(at, i18n.language, Date.now(), t)}</span>
      <VisitCount /></>}
      {!visit.pages[0].direct && <small>{t('visit.export')}</small>}
    </div>
    <Navigation.Provider value={navigation??null}><VisitFolds.Provider value={folds}>
      <Virtuoso key={visit.pages[0].previous + '/' + visit.pages.at(-1)?.next} ref={list} className="chat-scroll" data-testid="visit-scroll" data={model.rows}
        scrollerRef={setScroller} defaultItemHeight={90}
        itemContent={renderRow} computeItemKey={rowKey} rangeChanged={paint} components={components}
        increaseViewportBy={300} />
    </VisitFolds.Provider></Navigation.Provider>
  </div>
})
