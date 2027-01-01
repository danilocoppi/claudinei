import { useEffect, type RefObject } from 'react'

/** Diz ao CSS quanto da camada o teclado cobre (`--covered-top` e `--covered-bottom`). No Android a
 *  página encolhe sozinha e os dois ficam em zero; no iPhone o teclado passa por cima dela. */
export function useVisibleArea(layer: RefObject<HTMLElement>) {
  useEffect(() => {
    const view = window.visualViewport, e = layer.current
    if (!view || !e) return
    let last = view.height
    const fit = () => {
      // Com zoom de pinça a área também encolhe, mas por escolha de quem olha.
      const zoom = view.scale > 1.01, top = zoom ? 0 : Math.max(0, Math.round(view.offsetTop))
      e.style.setProperty('--covered-top', top + 'px')
      e.style.setProperty('--covered-bottom', (zoom ? 0 : Math.max(0, Math.round(e.clientHeight - top - view.height))) + 'px')
      // O teclado abriu: o campo em uso continua à vista. Com o foco num botão, o lugar da leitura fica como está.
      const field = document.activeElement
      if (!zoom && view.height < last && field?.matches('input, textarea') && e.contains(field)) field.scrollIntoView?.({ block: 'nearest' })
      last = view.height
    }
    fit()
    view.addEventListener('resize', fit)
    view.addEventListener('scroll', fit)
    return () => { view.removeEventListener('resize', fit); view.removeEventListener('scroll', fit) }
  }, [])
}
