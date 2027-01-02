import {wrapEvidence} from './Evidence'
import {usePick, type PickProps} from './usePick'
import { ReviewedInput } from '../components/ReviewedField'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { requestAppend } from '../branch/sideStore'
import { toViewport } from './coords'
import { guardLeaving } from './leaving'
import { usePane } from '../pane'
import { LeaveDialog } from './LeaveDialog'
import {
  accentColor, addMark, drawAnnotation, normRect, sendAnnotation, undoMark, type AnnotationState, type Mark,
} from './annotate'

type Viewport = { width: number; height: number }
type Tool = 'element' | 'rect' | 'arrow' | 'text' | 'crop'

type Props = PickProps & {
  /** O PNG do congelado; null enquanto ele não chega. */
  still: Blob | null
  viewport: Viewport
  url: string
  /** A sessão principal do terminal, cujo campo recebe a anotação. */
  localId?: string
  /** Sair (Cancelar, Escape, mandado, ou o congelado que não decodificou): quem chama descongela. */
  onExit(error?: string): void
}

const TOOLS: Tool[] = ['element', 'rect', 'arrow', 'text', 'crop']
/** O escurecido fora do recorte. */
const SHADE = 'rgba(0, 0, 0, 0.45)'

/**
 * A anotação sobre a tela congelada: o PNG do `freeze` é a base de um canvas
 * do tamanho do viewport; retângulo, seta, texto, recorte e desfazer, numa cor
 * só (`--accent`, lida uma vez). Sem laço de quadros nem animação: o canvas só
 * é redesenhado num evento (ponteiro, marca nova, desfazer). "Mandar ao campo"
 * sobe o recorte e acrescenta o texto com o token ao campo da principal.
 *
 * O bitmap do congelado é fechado ao desmontar (qualquer saída).
 *
 * Com trabalho feito (marca, recorte, elemento, comentário, texto no campo ou o
 * envio a caminho), a saída que alguém pede pergunta antes (`leaving.ts`), e a
 * tela segue congelada até a resposta. O que é forçado desmonta sem perguntar.
 */
export function Annotator({ still, viewport: vp, url, localId, onExit, ...pickProps }: Props) {
  const { t } = useTranslation()
  const rootRef = useRef<HTMLDivElement>(null)
  const areaRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const bitmapRef = useRef<ImageBitmap | null>(null)
  const colorRef = useRef('')
  const [ready, setReady] = useState(false)
  const [s, setS] = useState<AnnotationState>({ marks: [], crop: null })
  const [tool, setTool] = useState<Tool>('rect')
  const pick=usePick(pickProps,tool==='element',still)
  const [textAt, setTextAt] = useState<{ x: number; y: number } | null>(null)
  /**
   * O campo de texto aberto: a posição (o mesmo objeto de `textAt`) e o que já
   * foi digitado. Um clique em outro ponto grava este na posição dele antes de
   * abrir o novo; o fechamento de um campo que já não é o aberto é ignorado.
   */
  const field = useRef<{ at: { x: number; y: number }; text: string } | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [area, setArea] = useState<{ w: number; h: number } | null>(null)
  /** O arrasto em curso: o canto de partida e o ponto atual (px do viewport). */
  const drag = useRef<{ tool: Tool; x1: number; y1: number; x2: number; y2: number } | null>(null)
  const onExitRef = useRef(onExit)
  onExitRef.current = onExit
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  // A cor, uma vez; e o foco, para Escape e Mod+Z (e para as teclas não irem à página).
  useLayoutEffect(() => {
    if (rootRef.current) colorRef.current = accentColor(rootRef.current)
    rootRef.current?.focus({ preventScroll: true })
  }, [])

  // O congelado vira bitmap uma vez; fechado ao sair.
  useEffect(() => {
    if (!still) return
    setReady(false)
    let live = true
    let bmp: ImageBitmap | null = null
    createImageBitmap(still).then((b) => {
      if (!live) { b.close(); return }
      bmp = b
      bitmapRef.current = b
      setReady(true)
    }).catch(() => { if (live) onExitRef.current(t('browser.annotate.freezeFailed')) })
    return () => {
      live = false
      bitmapRef.current = null
      bmp?.close()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [still])

  // A área mede a si mesma: o canvas cabe nela sem passar da escala 1.
  useLayoutEffect(() => {
    const el = areaRef.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      const r = entries[entries.length - 1]?.contentRect
      if (!r || !(r.width > 0 && r.height > 0)) return
      const w = Math.round(r.width)
      const h = Math.round(r.height)
      setArea((cur) => (cur && cur.w === w && cur.h === h ? cur : { w, h }))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  /** Redesenha base, marcas, o arrasto em curso e o recorte. Só chamado por evento. */
  const redraw = useCallback(() => {
    const canvas = canvasRef.current
    const bmp = bitmapRef.current
    if (!canvas || !bmp) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const color = colorRef.current
    const d = drag.current
    const marks: Mark[] = d && (d.tool === 'rect' || d.tool === 'arrow')
      ? [...s.marks, { kind: d.tool, x1: d.x1, y1: d.y1, x2: d.x2, y2: d.y2 }]
      : s.marks
    ctx.clearRect(0, 0, vp.width, vp.height)
    drawAnnotation(ctx, bmp, marks, vp, color)
    const crop = d?.tool === 'crop' ? normRect(d.x1, d.y1, d.x2, d.y2, vp) : s.crop
    if (crop) {
      ctx.fillStyle = SHADE
      ctx.fillRect(0, 0, vp.width, crop.y)
      ctx.fillRect(0, crop.y + crop.h, vp.width, vp.height - crop.y - crop.h)
      ctx.fillRect(0, crop.y, crop.x, crop.h)
      ctx.fillRect(crop.x + crop.w, crop.y, vp.width - crop.x - crop.w, crop.h)
      ctx.setLineDash([6, 4])
      ctx.lineWidth = 2
      ctx.strokeStyle = color
      ctx.strokeRect(crop.x + 1, crop.y + 1, crop.w - 2, crop.h - 2)
      ctx.setLineDash([])
    }
  }, [s, vp])
  useEffect(() => { if (ready) redraw() }, [ready, redraw])

  const pos = (e: ReactPointerEvent) => {
    const r = canvasRef.current!.getBoundingClientRect()
    return toViewport(e.clientX, e.clientY, r, vp)
  }

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!ready || e.button !== 0 || sending) return
    e.preventDefault()
    const p = pos(e)
    if (tool === 'element') return pick.choose(p)
    if (tool === 'text') {
      saveField()
      field.current = { at: p, text: '' }
      setTextAt(p)
      return
    }
    drag.current = { tool, x1: p.x, y1: p.y, x2: p.x, y2: p.y }
    try { e.currentTarget.setPointerCapture?.(e.pointerId) } catch { /* ponteiro já solto */ }
  }
  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if(tool==='element' && ready && !sending) return pick.move(pos(e))
    const d = drag.current
    if (!d) return
    const p = pos(e)
    d.x2 = p.x
    d.y2 = p.y
    redraw()
  }
  const onPointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const d = drag.current
    if (!d) return
    drag.current = null
    const p = pos(e)
    d.x2 = p.x
    d.y2 = p.y
    if (d.tool === 'crop') {
      // Um clique sem arrasto tira o recorte.
      const crop = normRect(d.x1, d.y1, d.x2, d.y2, vp)
      setS((cur) => ({ ...cur, crop }))
    } else if (Math.abs(d.x2 - d.x1) >= 2 || Math.abs(d.y2 - d.y1) >= 2) {
      setS((cur) => addMark(cur, { kind: d.tool as 'rect' | 'arrow', x1: d.x1, y1: d.y1, x2: d.x2, y2: d.y2 }))
    } else {
      redraw()
    }
  }
  const onPointerCancel = () => {
    if (!drag.current) return
    drag.current = null
    redraw()
  }

  /** Grava o texto do campo aberto na posição dele (vazio, nada) e o esquece. */
  const saveField = () => {
    const f = field.current
    field.current = null
    const text = f?.text.trim()
    if (f && text) setS((cur) => addMark(cur, { kind: 'text', x: f.at.x, y: f.at.y, text }))
  }

  /** Enter ou sair do campo (`save`), ou Escape: só vale para o campo ainda aberto. */
  const closeField = (at: { x: number; y: number }, save: boolean) => {
    if (field.current?.at !== at) return
    if (save) saveField()
    else field.current = null
    setTextAt(null)
    rootRef.current?.focus({ preventScroll: true })
  }

  const undo = () => setS(undoMark)

  const [asking, setAsking] = useState(false)
  /** As saídas à espera da resposta, na ordem em que foram pedidas. */
  const exits = useRef<Array<() => void>>([])
  /** Quem tinha o foco ao perguntar. */
  const from = useRef<HTMLElement | null>(null)
  const left = useRef(false)
  /** O que se perderia agora. Lido na hora: o texto do campo e o arrasto não passam pelo estado. */
  const unfinished = () => !left.current && (!!s.marks.length || !!s.crop || !!pick.picks.length || !!pick.comment.trim() || pick.busy
    || !!field.current?.text.trim() || !!drag.current || !!rootRef.current?.querySelector('[data-paste-pending]'))
  const ask = (go?: () => void) => {
    if (go) exits.current.push(go)
    if (!asking) from.current = document.activeElement as HTMLElement | null
    setAsking(true)
  }
  const guard = useRef((_go?: () => void): boolean => false)
  guard.current = (go) => {
    // O envio a caminho também se perde com a saída, mesmo sem marca nenhuma.
    if (!unfinished() && !(sending && !left.current)) return false
    if (go) ask(go)
    return true
  }
  const side = usePane() ? 1 : 0
  useEffect(() => guardLeaving((go) => guard.current(go), side), [side])
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (guard.current()) { e.preventDefault(); e.returnValue = '' } }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [])
  /** Sai da anotação e segue para onde a pessoa pediu. */
  const exit = () => {
    left.current = true
    const next = exits.current.splice(0)
    if (asking) from.current?.focus({ preventScroll: true })
    onExitRef.current()
    for (const go of next) go()
  }
  const stay = () => {
    exits.current = []
    setAsking(false)
  }
  const cancel = () => { if (unfinished()) ask(); else exit() }
  // Quem continua a editar volta ao que editava, e não à aba em que tocou.
  useEffect(() => {
    if (!asking) return
    return () => {
      const root = rootRef.current, at = from.current
      if (!left.current) (root?.contains(at) ? at : root)?.focus({ preventScroll: true })
    }
  }, [asking])

  const send = async () => {
    const bmp = bitmapRef.current
    if (!bmp || !localId || sending) return
    setError(null)
    setSending(true)
    try {
      // Cancelado no meio do upload: nada vai ao campo (o anexo órfão some na rotação dos uploads).
      await sendAnnotation({
        picks:pick.picks,comment:pick.comment,localId, still: bmp, s, url, viewport: vp, color: colorRef.current,
        append: (id,text,files) => { if (alive.current) requestAppend(id,pick.picks.length?wrapEvidence(text):text,files) },
      })
      // A saída pedida durante o envio já não perde nada: segue.
      if (alive.current) exit()
    } catch (err) {
      if (alive.current) setError(t('browser.annotate.sendFailed', { detail: (err as Error).message }))
    } finally {
      if (alive.current) setSending(false)
    }
  }

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      cancel()
    } else if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
      e.preventDefault()
      e.stopPropagation()
      undo()
    }
  }

  const k = area ? Math.min(1, area.w / vp.width, area.h / vp.height) : 1

  return (
    <div ref={rootRef} className="browser-annot" data-testid="annotate" role="dialog" aria-label={t('browser.annotate.label')}
         tabIndex={-1} onKeyDown={onKeyDown}>
      <div className="browser-annot__bar">
        {TOOLS.map((tl) => (
          <button key={tl} type="button" className="ghost browser-annot__btn" aria-pressed={tool === tl}
                  disabled={!ready} onClick={() => setTool(tl)}>
            {t(`browser.annotate.${tl}`)}
          </button>
        ))}
        <button type="button" className="ghost browser-annot__btn" disabled={!ready || !s.marks.length} onClick={undo}>
          {t('browser.annotate.undo')}
        </button>
        <span className="browser-annot__gap" />
        <button type="button" className="ghost browser-annot__btn" onClick={cancel}>
          {t('browser.annotate.cancel')}
        </button>
        <button type="button" className="browser-annot__btn browser-annot__send" disabled={!ready || !localId || sending || pick.busy || (tool==='element' && !pick.picks.length)}
                onClick={() => { void send() }}>
          {t('browser.annotate.send')}
        </button>
      </div>
      {pick.controls}
      {error && <div className="browser-annot__error" role="alert">{error}</div>}
      {asking && <LeaveDialog onStay={stay} onLeave={exit} />}
      <div ref={areaRef} className="browser-annot__area">
        {!ready && <p className="browser-annot__waiting">{t('browser.annotate.waiting')}</p>}
        <div className="browser-annot__stage" hidden={!ready}
             style={{ width: Math.floor(vp.width * k), height: Math.floor(vp.height * k) }}>
          <canvas ref={canvasRef} className={`browser-annot__canvas browser-annot__canvas--${tool}`} data-testid="annotate-canvas"
                  width={vp.width} height={vp.height}
                  onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
                  onPointerCancel={onPointerCancel} onPointerLeave={pick.invalidate} />
          {pick.overlay(vp)}
          {/* Um campo novo a cada ponto (a `key`): o texto de um não passa ao outro. */}
          {textAt && (
            <TextField key={`${textAt.x},${textAt.y}`} at={textAt} vp={vp} label={t('browser.annotate.textField')}
                       onChange={(v) => { if (field.current?.at === textAt) field.current.text = v }}
                       onDone={() => closeField(textAt, true)} onCancel={() => closeField(textAt, false)} />
          )}
        </div>
      </div>
    </div>
  )
}

/** O campo do texto, no ponto clicado: Enter (ou sair do campo) põe a marca; Escape desiste. */
function TextField({ at, vp, label, onChange, onDone, onCancel }: {
  at: { x: number; y: number }; vp: Viewport; label: string; onChange(text: string): void; onDone(): void; onCancel(): void
}) {
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useLayoutEffect(() => { ref.current?.focus({ preventScroll: true }) }, [])
  const finish = (fn: () => void) => { if (done.current) return; done.current = true; fn() }
  return (
    <div onBlur={e => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) finish(onDone)
    }}>
      <ReviewedInput pasteField="annotation" reviewKey={[at.x, at.y].join(':')}
           ref={ref} className="browser-annot__text" aria-label={label} autoComplete="off" spellCheck={false}
           style={{ left: `${(at.x / vp.width) * 100}%`, top: `${(at.y / vp.height) * 100}%` }}
           onChange={(e) => onChange(e.target.value)}
           onKeyDown={(e) => {
             if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); finish(onDone) }
             else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(onCancel) }
             else e.stopPropagation()
           }} />
    </div>
  )
}
