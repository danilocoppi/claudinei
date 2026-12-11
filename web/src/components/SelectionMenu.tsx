import { Fragment, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { progressKey, useStore } from '../store'
import { copyText } from '../clipboard'
import { useRefChips } from '../chat/refChips'
import { asideState, sendAside } from '../branch/aside'
import { useSideStore } from '../branch/sideStore'
import {
  QUOTE_LIMIT, actionMessage, actionMode, isQuestion, optionLabel, type ChatSelection, type SendActionId,
} from '../chat/selection'
import type { SelectionMenuState } from '../chat/useSelectionMenu'
import { keyPos } from '../chat/reconcile'
import { createMark, deleteMark, patchMark } from '../marks/api'
import type { MarkState, SessionStatus } from '../types'
import { ViewportPopover } from './ViewportPopover'

/**
 * O campo da conversa não envia nesta sessão: o `disabled` do `ChatInput` no
 * ChatView. O menu usa o mesmo critério, porque um pedido de envio que chega a
 * um campo desligado seria descartado em silêncio.
 */
export function chatInputDisabled(status: SessionStatus | undefined): boolean {
  return status === 'dead' || status === 'stopped'
}

/**
 * As ações que enviam valem para a sessão: ela existe, roda no chat (não no
 * terminal) e o campo envia. O menu do trecho e o cartão "Esperando você" usam
 * o mesmo critério.
 */
export function actionsCanSend(status: SessionStatus | undefined): boolean {
  return !!status && status !== 'in_terminal' && !chatInputDisabled(status)
}

/** Uma ação sobre o trecho, como o menu e a barrinha de toque a mostram. */
export interface SelectionAction {
  key: string
  label: string
  /** O motivo de estar desligada (vira o `title`); `null` quando está ativa. */
  off: string | null
  run: () => void
}

/**
 * As ações sobre o trecho `selection`, em grupos, na ordem do menu. Copiar,
 * Citar e responder e Conversar sobre valem sempre; o resto envia e fica
 * desligado, com o motivo, quando a seleção pega mais de uma mensagem, passa
 * de `QUOTE_LIMIT` caracteres ou o terminal não recebe mensagens (as "à parte"
 * também com a lateral respondendo). Cada ação chama `onDone` ao ser acionada;
 * as "à parte" só quando a lateral recebeu, e a falha fica em `error`.
 *
 * Num trecho de uma mensagem só, o último grupo são as marcas do operador:
 * sem marca, Adicionar às pendências, Feito e Feito e avisar; dentro de uma
 * (`selection.markId`), Feito e Feito e avisar se aberta, Reabrir se feita, e
 * Remover marca. Como as "à parte", esperam a rota: fecham quando o servidor
 * gravou (o "Feito e avisar" só então pede o envio), e a falha fica em `error`.
 */
export function useSelectionActions(selection: ChatSelection, localId: string, onDone: () => void): {
  groups: SelectionAction[][]
  error: string | null
} {
  const { t, i18n } = useTranslation()
  const status = useStore((s) => s.sessions[localId]?.status)
  const projectId = useStore((s) => s.sessions[localId]?.projectId)
  const engine = useStore((s) => s.sessions[localId]?.engine)
  const aside = useSideStore((s) =>
    projectId != null && engine ? asideState(s.sides[progressKey(projectId, engine)]) : 'none')
  const engineSessionId = useStore((s) => s.sessions[localId]?.engineSessionId ?? null)
  // A marca como está agora (outra tela pode tê-la mudado ou apagado com o menu aberto).
  const mark = useStore((s) => selection.markId === undefined || projectId == null || !engine ? undefined
    : s.marks[progressKey(projectId, engine)]?.find((m) => m.id === selection.markId))
  const [asidePending, setAsidePending] = useState(false)
  const [markPending, setMarkPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const { text, single } = selection
  const inputOff = !actionsCanSend(status)
  const tooLong = (s: string) =>
    s.length > QUOTE_LIMIT ? t('selection.reason.tooLong', { limit: QUOTE_LIMIT.toLocaleString(i18n.language) }) : null
  const inputOffReason = inputOff ? t('selection.reason.inputOff') : null
  const sendOff = !single ? t('selection.reason.multi') : tooLong(text) ?? inputOffReason
  const asideOff = sendOff ?? (aside === 'busy' ? t('selection.reason.asideBusy') : null)

  const local = (run: () => void) => () => { onDone(); run() }
  const send = (id: SendActionId) => local(() => {
    useStore.getState().requestField(localId, { kind: 'send', text: actionMessage(id, text, t), mode: actionMode(id) })
  })
  // "À parte" espera a rota: fecha quando a lateral recebeu; se falhar, o erro
  // fica à mostra (o `side_busy` pelo texto da interface, nunca o cru).
  const sendToSide = (id: SendActionId) => () => {
    if (asidePending || projectId == null || !engine) return
    setAsidePending(true)
    setError(null)
    sendAside(projectId, engine, actionMessage(id, text, t))
      .then(() => onDone())
      .catch((err: Error & { code?: string }) => {
        setAsidePending(false)
        setError(err.code === 'side_busy' ? t('selection.reason.asideBusy') : t('selection.asideFailed', { detail: err.message }))
      })
  }

  // Marca: espera o servidor; só então fecha e, no "Feito e avisar", pede o envio.
  const markAction = (call: (projectId: number) => Promise<unknown>, notify?: string) => () => {
    if (markPending || projectId == null) return
    setMarkPending(true)
    setError(null)
    call(projectId)
      .then(() => {
        onDone()
        if (notify !== undefined) {
          useStore.getState().requestField(localId, {
            kind: 'send', text: actionMessage('doneNotify', notify, t), mode: actionMode('doneNotify'),
          })
        }
      })
      .catch((err: Error) => {
        setMarkPending(false)
        setError(t('selection.markFailed', { detail: err.message }))
      })
  }
  const newMark = (state: MarkState) => (pid: number) => createMark(pid, {
    engine: engine ?? '', engineSessionId, pos: keyPos(selection.entryKeys[0]) ?? null,
    quote: text, prefix: selection.prefix, suffix: selection.suffix, origin: 'message', state,
  })
  const markOff = projectId == null || !engine ? t('selection.reason.inputOff') : tooLong(text)
  const markGroup = (): SelectionAction[] => {
    if (!mark) {
      return [
        { key: 'markOpen', label: t('selection.menu.markOpen'), off: markOff, run: markAction(newMark('open')) },
        { key: 'markDone', label: t('selection.menu.markDone'), off: markOff, run: markAction(newMark('done')) },
        { key: 'markDoneNotify', label: t('selection.menu.markDoneNotify'), off: markOff ?? sendOff,
          run: markAction(newMark('done'), text) },
      ]
    }
    const remove = { key: 'markRemove', label: t('selection.menu.markRemove'), off: null,
      run: markAction((pid) => deleteMark(pid, mark.id)) }
    if (mark.state === 'done') {
      return [
        { key: 'markReopen', label: t('selection.menu.markReopen'), off: null,
          run: markAction((pid) => patchMark(pid, mark.id, { reopen: true })) },
        remove,
      ]
    }
    const done = (pid: number) => patchMark(pid, mark.id, { state: 'done' })
    return [
      { key: 'markDone', label: t('selection.menu.markDone'), off: null, run: markAction(done) },
      { key: 'markDoneNotify', label: t('selection.menu.markDoneNotify'), off: tooLong(mark.quote) ?? inputOffReason,
        run: markAction(done, mark.quote) },
      remove,
    ]
  }

  const opt = optionLabel(text)
  const groups: SelectionAction[][] = [
    [
      { key: 'copy', label: t('selection.menu.copy'), off: null, run: local(() => { void copyText(text) }) },
      { key: 'quote', label: t('selection.menu.quote'), off: null,
        run: local(() => useStore.getState().requestField(localId, { kind: 'quote', text })) },
      { key: 'talk', label: t('selection.menu.talk'), off: null,
        run: local(() => useRefChips.getState().add(localId, text)) },
    ],
    [
      { key: 'explain', label: t('selection.menu.explain'), off: sendOff, run: send('explain') },
      { key: 'explainAside', label: t('selection.menu.explainAside'), off: asideOff, run: sendToSide('explain') },
      { key: 'detail', label: t('selection.menu.detail'), off: sendOff, run: send('detail') },
      { key: 'detailAside', label: t('selection.menu.detailAside'), off: asideOff, run: sendToSide('detail') },
      { key: 'example', label: t('selection.menu.example'), off: sendOff, run: send('example') },
      { key: 'why', label: t('selection.menu.why'), off: sendOff, run: send('why') },
    ],
    [
      { key: 'choose', label: opt ? t('selection.menu.chooseLabel', { label: opt.label }) : t('selection.menu.choose'),
        off: sendOff, run: send('choose') },
      ...(isQuestion(text) ? [
        { key: 'yes', label: t('selection.menu.yes'), off: sendOff, run: send('yes') },
        { key: 'no', label: t('selection.menu.no'), off: sendOff, run: send('no') },
      ] : []),
    ],
    ...(single ? [markGroup()] : []),
  ]
  return { groups, error }
}

/**
 * O menu das ações sobre o trecho selecionado na conversa principal (as de
 * `useSelectionActions`), separadas por grupo; as desligadas mostram o motivo
 * no `title`.
 */
export function SelectionMenu({ state, localId, onClose }: {
  state: SelectionMenuState
  localId: string
  onClose(): void
}) {
  const { t } = useTranslation()
  const { groups, error } = useSelectionActions(state.selection, localId, onClose)
  const box = useRef<HTMLDivElement>(null)
  /** Onde o foco estava ao abrir: fechar sem acionar devolve o foco para lá. */
  const opener = useRef<HTMLElement | null>(null)

  const dismiss = () => {
    const back = opener.current
    onClose()
    if (back?.isConnected) back.focus({ preventScroll: true })
  }
  const dismissRef = useRef(dismiss)
  dismissRef.current = dismiss

  useEffect(() => {
    opener.current = document.activeElement as HTMLElement | null
    box.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true })
    // Esc em captura: fecha só este menu, antes de outro ouvinte ver a tecla.
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault(); e.stopPropagation()
      dismissRef.current()
    }
    // Clique fora fecha, sem engolir o clique (ele segue para onde foi dado).
    const onPointerDown = (e: PointerEvent) => {
      if (e.target instanceof Node && box.current?.contains(e.target)) return
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ouvintes do menu aberto; o `onClose` do hook é estável
  }, [])

  const act = (item: SelectionAction) => { if (!item.off) item.run() }

  const onItemKey = (e: KeyboardEvent<HTMLDivElement>, item: SelectionAction) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(item); return }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return
    e.preventDefault()
    const all = [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
    const at = all.indexOf(e.currentTarget)
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1
      : (at + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length
    all[next]?.focus()
  }

  return createPortal(
    <ViewportPopover x={state.x} y={state.y} minWidth={200}>
      <div ref={box} role="menu" aria-label={t('selection.menu.label')} className="sel-menu"
           onContextMenu={(e) => e.preventDefault()}>
        {groups.map((group, gi) => (
          <Fragment key={gi}>
            {gi > 0 && <div className="sess-pop__sep" role="separator" />}
            {group.map((item) => (
              <div key={item.key} role="menuitem" tabIndex={-1}
                   className={`sess-pop__item${item.off ? ' sess-pop__item--off' : ''}`}
                   aria-disabled={item.off ? true : undefined} title={item.off ?? undefined}
                   onClick={() => act(item)} onKeyDown={(e) => onItemKey(e, item)}>
                {item.label}
              </div>
            ))}
          </Fragment>
        ))}
        {error && <div className="sess-pop__error sel-menu__error" role="alert">{error}</div>}
      </div>
    </ViewportPopover>,
    document.body,
  )
}
