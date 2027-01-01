import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes } from 'react'
import { useTranslation } from 'react-i18next'

// Lugar do aviso: 40 px e o vão (ver .strip__edge no CSS).
const EDGE = 46

/** Faixa que rola de lado. Com itens fora dela, um aviso ao lado diz quantos e leva até eles, como
 *  nas abas da conversa. `current` muda junto com o item marcado, que então volta à vista. */
export function Strip({ current, children, ...row }: HTMLAttributes<HTMLDivElement> & { current?: string }) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDivElement>(null)
  // "antes,depois"; vazio, tudo cabe e o aviso não existe.
  const [out, setOut] = useState('')
  const measure = () => {
    const e = ref.current
    if (!e) return
    const left = e.scrollLeft, right = left + e.clientWidth, items = [...e.children] as HTMLElement[]
    // O próprio aviso ocupa lugar: sem ele, caberia tudo?
    setOut(e.scrollWidth <= e.clientWidth + (e.parentElement!.childElementCount > 1 ? EDGE : 0) + 1 ? ''
      : [items.filter(x => x.offsetLeft < left - 8).length, items.filter(x => x.offsetLeft >= left - 8 && x.offsetLeft + x.offsetWidth > right + 8).length].join())
  }
  useLayoutEffect(measure)
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    const size = new ResizeObserver(measure)
    size.observe(ref.current!)
    return () => size.disconnect()
  }, [])
  const show = (item?: Element | null) => {
    const e = ref.current!
    if (item instanceof HTMLElement && e.contains(item) && (item.offsetLeft < e.scrollLeft || item.offsetLeft + item.offsetWidth > e.scrollLeft + e.clientWidth)) e.scrollLeft = item.offsetLeft - (e.clientWidth - item.offsetWidth) / 2
  }
  useLayoutEffect(() => show(ref.current!.querySelector('[aria-selected="true"], [aria-pressed="true"]')), [current, !out])
  const [before, after] = out.split(',').map(Number), title = t('sidebar.showMore', { count: before + after })
  // O Tab para num item cortado sem trazê-lo inteiro. No toque não se mexe: a faixa andaria debaixo do dedo.
  return <div className="strip" onKeyUp={e => { if (e.key === 'Tab') show(document.activeElement) }}>
    <div {...row} ref={ref} onScroll={measure}>{children}</div>
    {/* Anda para a frente; no fim, volta ao começo. Fora do Tab: pelo teclado, todos os itens já são alcançados. */}
    {out && <button type="button" tabIndex={-1} className="ghost strip__edge" title={title} aria-label={title}
      onClick={() => { const e = ref.current!; e.scrollLeft = after ? e.scrollLeft + e.clientWidth * .8 : 0 }}>{before > 0 && '‹'}{before + after}{after > 0 && '›'}</button>}
  </div>
}
