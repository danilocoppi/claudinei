import type { DragEventHandler } from 'react'

/** O título de uma seção da lateral, que a abre e fecha: seta, nome e conta. Um só para todas. */
export function SectionHead({ label, count, open, toggle, waiting, drop }: {
  label: string; count: number; open: boolean; toggle: () => void; waiting?: boolean
  /** O título da árvore também recebe o arraste: soltar nele põe no topo. */
  drop?: { marked: boolean; onDragOver: DragEventHandler; onDragLeave: DragEventHandler; onDrop: DragEventHandler }
}) {
  const { marked, ...drag } = drop ?? { marked: false }
  return (
    <button type="button" className={`triage-section__header${waiting ? ' triage-section__header--waiting' : ''}${marked ? ' drop-after' : ''}`}
            aria-expanded={open} onClick={toggle} {...drag}>
      <svg className={`triage-caret ${open ? 'open' : ''}`} width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 4.5v15a1 1 0 0 0 1.52.86l12.2-7.5a1 1 0 0 0 0-1.72L9.52 3.64A1 1 0 0 0 8 4.5Z" /></svg>
      <span className="eyebrow">{label}</span>
      <span className="triage-section__count">{count}</span>
    </button>
  )
}
