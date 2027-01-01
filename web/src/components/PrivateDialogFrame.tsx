import {useRef,type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import {useDialogKeys} from './undo/useDialogKeys'
import './private-cards.css'

export function Dialog({title,close,children}:{title:string;close:()=>void;children:ReactNode}){
  const box=useRef<HTMLDivElement>(null)
  const keys=useDialogKeys(box,close)
  return createPortal(<div className="waiting-overlay private-overlay">
    <div className="waiting-dialog tab-dialog private-dialog" role="dialog" aria-modal="true" aria-label={title}
      ref={box} tabIndex={-1} onKeyDown={e=>{keys(e);e.stopPropagation()}} onPaste={e=>e.stopPropagation()}>
      <h3>{title}</h3>{children}
    </div>
  </div>,document.body)
}
