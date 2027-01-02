import { useChatKey } from '../tabScope'
import { useTabLine } from '../tabDirectory'
import { useTelaEstreita } from '../useTelaEstreita'
import { useVisibleArea } from '../useVisibleArea'
import { arrowNav } from '../press'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from '../store'
import { useSideStore } from '../branch/sideStore'
import type { SessionStatus } from '../types'
import { ProgressColumn } from '../components/ProgressColumn'
import { SideColumn } from '../components/SideColumn'
import { useBrowserStore } from './browserStore'
import { useColumn, useColumnOver, useColumnStore, useEffectiveView } from './columnStore'
import { columnWidth, tabsFor, type View } from './columnModel'
import { ViewIcon } from './ViewIcon'
import { ColumnResizer } from './ColumnResizer'
import { deferred } from '../deferred'

const BrowserColumn = deferred(() => import('./BrowserColumn').then(m => m.BrowserColumn))

type Props = { projectId: number; engine: string; localId: string; sessionStatus?: SessionStatus }

/**
 * A última lateral vista de cada terminal (o `info.id`, ou null sem lateral),
 * fora do componente: voltar do painel ao chat remonta a coluna, e a lateral
 * que já estava lá não "nasce" de novo.
 */
const seenSide = new Map<string, string | null>()

/**
 * A lateral do terminal nasceu (null → id) ou sumiu (id → null): ela toma a
 * coluna, e ao sumir volta a vista de antes. Trocar de terminal não conta: o
 * operador vai a outro terminal, não a outra vista.
 *
 * Só vale o que já foi lido nesta conexão (`readAt` do sideStore igual ao
 * `progressEpoch`). Antes disso, "sem lateral" no store quer dizer "ainda não
 * lido": a lateral que o terminal já tinha, trazida pela leitura depois de
 * trocar de terminal, não é nascida. Por isso a troca para um terminal não lido
 * esquece a última lateral vista dele, e a leitura só a anota.
 */
function useSideTakesColumn(key: string): void {
  const sideId = useSideStore((s) => s.sides[key]?.info.id ?? null)
  const epoch = useStore((s) => s.progressEpoch)
  const known = useSideStore((s) => s.readAt[key] === epoch)
  const lastKey = useRef<string | null>(null)
  const column = useColumn().store
  useLayoutEffect(() => {
    const switched = lastKey.current !== null && lastKey.current !== key
    lastKey.current = key
    if (!known) {
      if (switched) seenSide.delete(key)
      return
    }
    const before = seenSide.get(key)
    seenSide.set(key, sideId)
    if (switched || before === undefined || before === sideId) return
    if (sideId && !before) column.getState().sideBorn()
    else if (!sideId && before) column.getState().sideGone()
  }, [key, sideId, known])
}

/**
 * A largura do `.chat-layout` (a área do chat com a coluna), medida ao montar e
 * quando ela muda (janela, lista de terminais alargada), com a coluna aberta ou
 * não: dela sai se a coluna cabe ao lado da conversa. Alargar a coluna não a
 * muda: a área é a do pai.
 */
function useArea(probe: React.RefObject<HTMLElement>): void {
  const phone = useTelaEstreita()
  const { setRoom } = useColumn()
  useLayoutEffect(() => setRoom({ phone }), [phone])
  useLayoutEffect(() => {
    const el = probe.current?.parentElement
    if (!el) return
    const measure = () => setRoom({ area: el.clientWidth })
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [probe])
}

/**
 * A coluna da direita do chat: as abas das vistas que existem e a vista
 * (Acompanhamento, Lateral ou Navegador). Onde não cabe ao lado da conversa, ela
 * fica por cima, e as abas ganham a volta para a conversa. Sem transição nem
 * animação (frontend sem GPU): a marca da aba é estática.
 */
export function RightColumn(props: Props) {
  const { projectId, engine } = props
  const key = useChatKey(projectId, engine)
  useSideTakesColumn(key)
  const probe = useRef<HTMLSpanElement>(null)
  useArea(probe)
  const { store } = useColumn()
  // Noutro terminal, o pedido deste não vale mais: ao voltar, aparece a conversa.
  useEffect(() => () => { if (store.getState().front === key) store.setState({ front: null }) }, [key])
  const view = useEffectiveView(projectId, engine)
  return <><span ref={probe} hidden />{view && <Column {...props} columnKey={key} view={view} />}</>
}

/**
 * Ao cobrir a conversa, o foco vai à aba aberta; ao sair, volta a quem o tinha. Campo de
 * texto no toque fica de fora: traria o teclado de quem só voltou para ler.
 */
function useCoverFocus(ref: React.RefObject<HTMLElement>, over: boolean): void {
  useLayoutEffect(() => {
    if (!over) return
    const last = document.activeElement
    if (last && ref.current?.contains(last)) return
    ref.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true })
    return () => {
      const at = document.activeElement
      if (at && at !== document.body && !ref.current?.contains(at)) return
      // A conversa só volta a aceitar foco depois que a classe do `.chat-layout` muda.
      requestAnimationFrame(() => {
        if (!(last instanceof HTMLElement) || !last.isConnected || document.activeElement !== document.body) return
        if (!last.matches('input, textarea') || window.matchMedia?.('(hover: hover)').matches) last.focus({ preventScroll: true })
      })
    }
  }, [over])
}

/** Onde a leitura de cada Acompanhamento parou: trocar de vista desmonta a lista. */
const places = new Map<string, number>()

function Column({ projectId, engine, localId, sessionStatus, columnKey: key, view }: Props & { columnKey: string; view: View }) {
  const { t } = useTranslation()
  const hasSide = useSideStore((s) => !!s.sides[key])
  const hasBrowser = useBrowserStore((s) => !!s.tabs[key] || !!s.failed[key])
  const over = useColumnOver(view)
  const { store } = useColumn()
  const fullscreen = store((s) => s.fullscreen) && !over
  // A marca é do terminal, e não do lado.
  const marked = useColumnStore((s) => s.marks[key])
  const stored = store((s) => s.widths[view])
  const area = store((s) => s.area)
  const ref = useRef<HTMLElement>(null)
  useVisibleArea(ref)
  useCoverFocus(ref, over)
  const name = useStore((s) => s.projects.find((p) => p.id === projectId)?.name)
  const tab = useTabLine(localId)
  // A conversa de trás está parada à espera de quem olha a coluna.
  const waits = useStore((s) => !!s.sessions[localId]?.pendingQuestion || !!s.sessions[localId]?.pendingPermissions?.length)
  /** A largura durante o arrasto, ainda sem gravar. */
  const [live, setLive] = useState<number | null>(null)
  useEffect(() => { setLive(null) }, [view])
  useLayoutEffect(() => {
    const list = ref.current?.querySelector('.progress__body'), top = places.get(key)
    if (list && top) list.scrollTop = top
  }, [view, key])
  // A vista num elemento guardado: o arrasto do puxador redesenha a coluna a cada
  // `pointermove` (a largura), e o React pula a vista inteira quando o elemento é o mesmo.
  const body = useMemo(() => (
    view === 'progress' ? <ProgressColumn projectId={projectId} engine={engine} localId={localId} sessionStatus={sessionStatus} />
      : view === 'side' ? <SideColumn projectId={projectId} engine={engine} localId={localId} />
        : <BrowserColumn key={key} projectId={projectId} engine={engine} localId={localId} />
  ), [view, projectId, engine, localId, sessionStatus, key])

  const width = live ?? columnWidth(view, stored, area)
  const fit = (px: number) => columnWidth(view, px, area)
  const { selectView, closeColumn, toggleFullscreen, setWidth } = store.getState()

  return (
    <aside ref={ref} className={`right-column${over ? ' right-column--over' : fullscreen ? ' right-column--full' : ''}`} data-view={view}
           style={over || fullscreen ? undefined : { width }} aria-label={t('browser.column.label')}>
      {!fullscreen && !over && (
        <ColumnResizer width={width} onMove={(px) => setLive(fit(px))}
                       onCommit={(px) => { setWidth(view, fit(px)); setLive(null) }} />
      )}
      {over && <p className="right-column__from">{name}{tab && ' · ' + tab}</p>}
      <div className="right-column__bar" onKeyDown={(e) => arrowNav(e, ['ArrowLeft', 'ArrowRight'])}>
        {over && (
          <button type="button" data-nav className="right-column__tab right-column__back" onClick={closeColumn}
                  aria-label={t('browser.column.back') + (waits ? ' · ' + t('browser.column.waits') : '')}>
            <span aria-hidden="true"><ViewIcon view="chat" />{waits && <b className="right-column__waits">!</b>}</span>
            <span>{t('browser.column.chat')}</span>
          </button>
        )}
        <div className="right-column__tabs" role="tablist" aria-label={t('browser.column.label')}>
          {tabsFor({ side: hasSide, browser: hasBrowser }).map((v) => (
            <button key={v} type="button" role="tab" data-nav aria-selected={v === view} title={t(`browser.column.tabs.${v}`)}
                    className={`right-column__tab${v === view ? ' right-column__tab--on' : ''}`}
                    onClick={() => selectView(v)}>
              <ViewIcon view={v} />
              <span>{t(`browser.column.tabs.${v}`)}</span>
              {marked?.includes(v) && v !== view && (
                <span className="right-column__mark" aria-hidden="true" />
              )}
            </button>
          ))}
        </div>
        {!over && <>
          <button type="button" className="ghost right-column__btn" aria-pressed={fullscreen}
                  aria-label={fullscreen ? t('browser.column.exitFullscreen') : t('browser.column.fullscreen')}
                  title={fullscreen ? t('browser.column.exitFullscreen') : t('browser.column.fullscreen')}
                  onClick={toggleFullscreen}>
            {fullscreen ? '⤡' : '⤢'}
          </button>
          <button type="button" className="ghost right-column__btn" aria-label={t('browser.column.close')}
                  title={t('browser.column.close')} onClick={closeColumn}>×</button>
        </>}
      </div>
      <div className="right-column__view"
           onScrollCapture={(e) => { if (e.target instanceof Element && e.target.matches('.progress__body')) places.set(key, e.target.scrollTop) }}>{body}</div>
    </aside>
  )
}
