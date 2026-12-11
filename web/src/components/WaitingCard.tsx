import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useStore } from '../store'
import { useMarks } from '../marks/useMarks'
import { clearDoneMarks, createMark, deleteMark, patchMark } from '../marks/api'
import { QUOTE_LIMIT, actionMessage, actionMode } from '../chat/selection'
import { gotoMessage } from '../chat/findRun'
import type { OperatorMark } from '../types'
import { actionsCanSend } from './SelectionMenu'
import { ViewportPopover } from './ViewportPopover'

/**
 * Cartão "Esperando você" do Acompanhamento: o que o agente pôs em `waiting`
 * e as pendências do próprio operador (marcas de trecho, rótulo "seu"), cada
 * um com caixinha. Ver docs/superpowers/specs/2026-12-11-acoes-sobre-trecho-e-pendencias-design.md.
 *
 * O feito de um item do agente é uma marca `agent_waiting` com o texto exato
 * do item: o mesmo texto num `update_progress` novo continua marcado, e a marca
 * de um item que o agente tirou não aparece. Estático (sem GPU).
 */

/** Um item do cartão: do agente (com a marca de feito, se há) ou do operador. */
type Entry =
  | { kind: 'agent'; text: string; mark?: OperatorMark }
  | { kind: 'mine'; text: string; mark: OperatorMark }

const isDone = (e: Entry) => (e.kind === 'agent' ? !!e.mark : e.mark.state === 'done')

/** Os itens do cartão: abertos (do agente, depois do operador) e feitos, na mesma ordem. */
export function waitingEntries(marks: OperatorMark[], agentItems: string[]): { open: Entry[]; done: Entry[] } {
  const doneByText = new Map<string, OperatorMark>()
  for (const m of marks) if (m.origin === 'agent_waiting' && m.state === 'done') doneByText.set(m.quote, m)
  const all: Entry[] = [
    ...agentItems.map((text): Entry => ({ kind: 'agent', text, mark: doneByText.get(text) })),
    ...marks.filter((m) => m.origin === 'message').map((m): Entry => ({ kind: 'mine', text: m.quote, mark: m })),
  ]
  return { open: all.filter((e) => !isDone(e)), done: all.filter(isDone) }
}

/** O cartão tem o que mostrar: itens do agente ou pendências do operador (abertas ou feitas). */
export function hasWaitingItems(marks: OperatorMark[], agentItems: string[]): boolean {
  return agentItems.length > 0 || marks.some((m) => m.origin === 'message')
}

export function WaitingCard({ projectId, engine, localId, agentItems }: {
  projectId: number
  engine: string
  /** A sessão do chat ao lado (para avisar o agente e rolar até a mensagem). */
  localId?: string
  agentItems: string[]
}) {
  const { t, i18n } = useTranslation()
  const marks = useMarks(projectId, engine)
  const status = useStore((s) => (localId ? s.sessions[localId]?.status : undefined))
  const engineSessionId = useStore((s) => (localId ? s.sessions[localId]?.engineSessionId ?? null : null))
  const [showDone, setShowDone] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** O item do agente cuja caixinha pergunta "Feito" ou "Feito e avisar", e onde. */
  const [ask, setAsk] = useState<{ text: string; x: number; y: number } | null>(null)
  const { open, done } = useMemo(() => waitingEntries(marks, agentItems), [marks, agentItems])

  if (open.length === 0 && done.length === 0) return null

  /** Uma ida ao servidor por vez; a lista nova chega pelo WebSocket (`operator_marks`). */
  const run = (call: () => Promise<unknown>, then?: () => void) => {
    if (busy) return
    setBusy(true)
    setError(null)
    call()
      .then(() => { setBusy(false); then?.() })
      .catch((err: Error) => { setBusy(false); setError(t('progress.waitingFailed', { detail: err.message })) })
  }

  const markAgentDone = (text: string, notify: boolean) => {
    setAsk(null)
    run(
      () => createMark(projectId, {
        engine, engineSessionId: null, pos: null, quote: text, prefix: '', suffix: '', origin: 'agent_waiting', state: 'done',
      }),
      notify && localId
        ? () => useStore.getState().requestField(localId, {
          kind: 'send', text: actionMessage('doneNotify', text, t), mode: actionMode('doneNotify'),
        })
        : undefined,
    )
  }

  const notifyOff = (text: string): string | null => {
    if (!localId || !actionsCanSend(status)) return t('selection.reason.inputOff')
    if (text.length > QUOTE_LIMIT) return t('selection.reason.tooLong', { limit: QUOTE_LIMIT.toLocaleString(i18n.language) })
    return null
  }

  const toggle = (e: Entry, box: HTMLElement) => {
    if (e.kind === 'mine') {
      run(() => patchMark(projectId, e.mark.id, { state: e.mark.state === 'done' ? 'open' : 'done' }))
    } else if (e.mark) {
      const id = e.mark.id
      run(() => deleteMark(projectId, id))
    } else {
      const r = box.getBoundingClientRect()
      setAsk({ text: e.text, x: r.left, y: r.bottom + 4 })
    }
  }

  const row = (e: Entry, i: number) => {
    const d = isDone(e)
    // Só o trecho ancorado na conversa que está aberta tem atalho até a mensagem.
    const pos = e.kind === 'mine' && localId && e.mark.pos !== null && !!engineSessionId
      && e.mark.engineSessionId === engineSessionId ? e.mark.pos : null
    return (
      <li key={e.kind === 'mine' ? `m${e.mark.id}` : `a${i}`} className={`waiting__item${d ? ' waiting__item--done' : ''}`}>
        <input type="checkbox" className="waiting__check" checked={d} disabled={busy} aria-label={e.text}
               onChange={(ev) => toggle(e, ev.currentTarget)} />
        {pos !== null && localId ? (
          <button type="button" className="waiting__text waiting__link" title={t('progress.goTo')}
                  onClick={() => gotoMessage(localId, pos)}>{e.text}</button>
        ) : <span className="waiting__text">{e.text}</span>}
        {e.kind === 'mine' && <span className="waiting__mine">{t('progress.mine')}</span>}
      </li>
    )
  }

  return (
    <section className="progress__card progress__waiting">
      <h3>{t('progress.waiting')}</h3>
      {open.length > 0 && <ul>{open.map(row)}</ul>}
      {done.length > 0 && (
        <div className="waiting__done">
          <button type="button" className="waiting__done-toggle" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
            <span aria-hidden="true">{showDone ? '▾' : '▸'} </span>{t('progress.doneCount', { n: done.length })}
          </button>
          {showDone && (
            <>
              <ul>{done.map(row)}</ul>
              <button type="button" className="ghost waiting__clear" disabled={busy}
                      onClick={() => run(() => clearDoneMarks(projectId, engine))}>{t('progress.clearDone')}</button>
            </>
          )}
        </div>
      )}
      {error && <p className="waiting__error" role="alert">{error}</p>}
      {ask && (
        <DoneMenu x={ask.x} y={ask.y} notifyOff={notifyOff(ask.text)} onClose={() => setAsk(null)}
                  onDone={() => markAgentDone(ask.text, false)} onDoneNotify={() => markAgentDone(ask.text, true)} />
      )}
    </section>
  )
}

/**
 * A pergunta da caixinha de um item do agente: "Feito" (só marca) ou "Feito e
 * avisar" (marca e manda "Feito: <item>"). Esc e clique fora fecham.
 */
function DoneMenu({ x, y, notifyOff, onDone, onDoneNotify, onClose }: {
  x: number
  y: number
  /** Por que o "Feito e avisar" está desligado; null quando vale. */
  notifyOff: string | null
  onDone(): void
  onDoneNotify(): void
  onClose(): void
}) {
  const { t } = useTranslation()
  const box = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    box.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true })
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault(); e.stopPropagation()
      closeRef.current()
    }
    const onPointerDown = (e: PointerEvent) => {
      if (e.target instanceof Node && box.current?.contains(e.target)) return
      closeRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [])

  const items = [
    { key: 'done', label: t('selection.menu.markDone'), off: null, run: onDone },
    { key: 'notify', label: t('selection.menu.markDoneNotify'), off: notifyOff, run: onDoneNotify },
  ]
  const onItemKey = (e: KeyboardEvent<HTMLDivElement>, item: (typeof items)[number]) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (!item.off) item.run(); return }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const all = [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
    all[(all.indexOf(e.currentTarget) + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus()
  }

  return createPortal(
    <ViewportPopover x={x} y={y} minWidth={160}>
      <div ref={box} role="menu" aria-label={t('progress.doneMenu')}>
        {items.map((item) => (
          <div key={item.key} role="menuitem" tabIndex={-1}
               className={`sess-pop__item${item.off ? ' sess-pop__item--off' : ''}`}
               aria-disabled={item.off ? true : undefined} title={item.off ?? undefined}
               onClick={() => { if (!item.off) item.run() }} onKeyDown={(e) => onItemKey(e, item)}>
            {item.label}
          </div>
        ))}
      </div>
    </ViewportPopover>,
    document.body,
  )
}
