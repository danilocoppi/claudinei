import { useId, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useDialogKeys } from '../components/undo/useDialogKeys'
import { hold } from '../sight'

/**
 * "Descartar a anotação?": a pergunta antes de uma saída que a perderia. O foco entra no botão que
 * continua a edição, o Tab fica preso, e o Esc ou o toque fora também continuam: só o botão que diz
 * descartar descarta. Os primeiros 400 ms não respondem, para o segundo toque de quem bateu duas
 * vezes na aba não cair nele.
 */
export function LeaveDialog({ onStay, onLeave }: { onStay(): void; onLeave(): void }) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDivElement>(null), id = useId()
  const onKeyDown = useDialogKeys(ref, onStay)
  useLayoutEffect(() => {
    hold(ref.current!)
    ref.current!.querySelector('button')!.focus({ preventScroll: true })
  }, [])
  const ready = (go: () => void) => () => { if (!ref.current?.dataset.settling) go() }
  return createPortal(
    <div className="modal-overlay" onClick={(e) => { e.stopPropagation(); if (e.target === e.currentTarget) ready(onStay)() }}>
      <div ref={ref} className="glass leave-ask" role="alertdialog" aria-modal="true" aria-labelledby={id} aria-describedby={id + 'd'}
           tabIndex={-1} onKeyDown={onKeyDown}>
        <h3 id={id}>{t('browser.annotate.leaveTitle')}</h3>
        <p id={id + 'd'}>{t('browser.annotate.leaveText')}</p>
        <div>
          <button type="button" onClick={ready(onStay)}>{t('browser.annotate.stay')}</button>
          <button type="button" className="ghost" onClick={ready(onLeave)}>{t('browser.annotate.leave')}</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
