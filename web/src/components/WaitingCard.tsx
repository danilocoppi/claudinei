import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from '../store'
import { useMarks } from '../marks/useMarks'
import { clearDoneMarks, createMark, deleteMark, patchMark } from '../marks/api'
import { QUOTE_LIMIT, actionMessage, actionMode } from '../chat/selection'
import { gotoMessage } from '../chat/findRun'
import type { OperatorMark } from '../types'
import { useColumnStore } from '../browser/columnStore'
import { actionsCanSend } from './SelectionMenu'
import { ActionPopup } from './ActionPopup'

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

/**
 * Depois de uma mudança gravada, o cartão espera o store trazer a lista nova
 * (pelo WebSocket) antes de aceitar outro clique; sem ela neste prazo (conexão
 * caída), libera mesmo assim.
 */
const AWAIT_STORE_MS = 5_000

/** A coluna cobre o chat: tela estreita (`.progress` em tela cheia no celular) ou a coluna em tela cheia. */
const narrowScreen = () => typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 768px)')?.matches

/** Leva à mensagem; antes, tira a coluna da frente do chat, para a rolagem aparecer. */
function goToMessage(localId: string, pos: number): void {
  const column = useColumnStore.getState()
  if (narrowScreen()) column.closeColumn()
  else if (column.fullscreen) column.toggleFullscreen()
  gotoMessage(localId, pos)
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
  const [pending, setPending] = useState(false)
  const pendingRef = useRef(false)
  /** A lista de marcas de quando a última mudança saiu: enquanto o store tem esta, a mudança ainda não chegou. */
  const [awaiting, setAwaiting] = useState<OperatorMark[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** O item do agente cuja caixinha pergunta "Feito" ou "Feito e avisar", a caixinha e onde. */
  const [ask, setAsk] = useState<{ text: string; opener: HTMLElement; x: number; y: number } | null>(null)
  const { open, done } = useMemo(() => waitingEntries(marks, agentItems), [marks, agentItems])
  const busy = pending || (awaiting !== null && awaiting === marks)

  useEffect(() => {
    if (!awaiting || pending) return
    const id = setTimeout(() => setAwaiting(null), AWAIT_STORE_MS)
    return () => clearTimeout(id)
  }, [awaiting, pending])

  if (open.length === 0 && done.length === 0) return null

  /**
   * Uma mudança por vez: o cartão fica ocupado da ida ao servidor até o store
   * trazer a lista nova (`operator_marks`), para um segundo clique rápido não
   * criar outra marca. `call` devolve false quando o servidor não mudou nada.
   */
  const run = (call: () => Promise<boolean | void>, then?: () => void) => {
    if (pendingRef.current || busy) return
    pendingRef.current = true
    setPending(true)
    setAwaiting(marks)
    setError(null)
    call()
      .then((changed) => {
        pendingRef.current = false
        setPending(false)
        if (changed === false) setAwaiting(null)
        then?.()
      })
      .catch((err: Error) => {
        pendingRef.current = false
        setPending(false)
        setAwaiting(null)
        setError(t('progress.waitingFailed', { detail: err.message }))
      })
  }

  /** Por que o "Feito e avisar" não vale para `text` com a sessão em `st`; null quando vale. */
  const notifyOff = (text: string, st = status): string | null => {
    if (!localId || !actionsCanSend(st)) return t('selection.reason.inputOff')
    if (text.length > QUOTE_LIMIT) return t('selection.reason.tooLong', { limit: QUOTE_LIMIT.toLocaleString(i18n.language) })
    return null
  }

  /** "Feito e avisar" só avisa se o terminal ainda recebe mensagens quando a marca foi gravada. */
  const notify = (text: string) => {
    if (!localId) return
    const off = notifyOff(text, useStore.getState().sessions[localId]?.status)
    if (off) {
      setError(t('progress.notifyFailed', { reason: off }))
      return
    }
    useStore.getState().requestField(localId, {
      kind: 'send', text: actionMessage('doneNotify', text, t), mode: actionMode('doneNotify'),
    })
  }

  const markAgentDone = (text: string, withNotice: boolean) => {
    setAsk(null)
    run(
      () => createMark(projectId, {
        engine, engineSessionId: null, pos: null, quote: text, prefix: '', suffix: '', origin: 'agent_waiting', state: 'done',
      }).then(() => undefined),
      withNotice ? () => notify(text) : undefined,
    )
  }

  const toggle = (e: Entry, box: HTMLElement) => {
    if (busy) return
    if (e.kind === 'mine') {
      run(() => patchMark(projectId, e.mark.id, { state: e.mark.state === 'done' ? 'open' : 'done' }).then(() => undefined))
    } else if (e.mark) {
      const id = e.mark.id
      run(() => deleteMark(projectId, id))
    } else if (ask?.text === e.text) {
      // A mesma caixinha com a pergunta aberta: fecha.
      setAsk(null)
    } else {
      const r = box.getBoundingClientRect()
      setAsk({ text: e.text, opener: box, x: r.left, y: r.bottom + 4 })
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
                  onClick={() => goToMessage(localId, pos)}>{e.text}</button>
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
              {/* Só as do operador: o feito de um item que o agente ainda lista fica. */}
              <button type="button" className="ghost waiting__clear" disabled={busy}
                      onClick={() => run(() => clearDoneMarks(projectId, engine, 'message').then((n) => n > 0))}>
                {t('progress.clearDone')}
              </button>
            </>
          )}
        </div>
      )}
      {error && <p className="waiting__error" role="alert">{error}</p>}
      {/* `key`: a pergunta de outro item é outro menu — o `opener` do ActionPopup é o de quando abriu. */}
      {ask && (
        <ActionPopup key={ask.text} x={ask.x} y={ask.y} minWidth={160} label={t('progress.doneMenu')} opener={ask.opener}
                     onClose={() => setAsk(null)} groups={[[
                       { key: 'done', label: t('selection.menu.markDone'), run: () => markAgentDone(ask.text, false) },
                       { key: 'notify', label: t('selection.menu.markDoneNotify'), off: notifyOff(ask.text),
                         run: () => markAgentDone(ask.text, true) },
                     ]]} />
      )}
    </section>
  )
}
