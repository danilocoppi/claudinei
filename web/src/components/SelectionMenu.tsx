import { paneArg, usePane } from '../pane'
import {hasOriginal,originalText} from '../chat/original'
import { extraId } from '../tabScope'
import { useEffect, useRef, useState } from 'react'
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
import { createMessageMark } from '../marks/useMarks'
import { deleteMark, patchMark } from '../marks/api'
import type { MarkState, SessionStatus } from '../types'
import { ActionPopup, type PopupItem } from './ActionPopup'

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
export interface SelectionAction extends PopupItem {
  /** O motivo de estar desligada (vira o `title`); `null` quando está ativa. */
  off: string | null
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
 * Antes de a conversa ter `engineSessionId`, marcar um trecho novo fica
 * desligado: a marca seria de conversa nenhuma, e nunca apareceria.
 *
 * A resposta da rota que chega com o menu já fechado não fecha nada (o menu
 * aberto depois é outro) nem mexe no estado.
 */
export function useSelectionActions(selection: ChatSelection, localId: string, onDone: () => void): {
  groups: SelectionAction[][]
  error: string | null
} {
  const { t, i18n } = useTranslation()
  const status = useStore((s) => s.sessions[localId]?.status)
  const projectId = useStore((s) => s.sessions[localId]?.projectId)
  const engine = useStore((s) => s.sessions[localId]?.engine)
  const at = paneArg(usePane())
  const extra = useStore(s => extraId(s.sessions[localId]))
  const aside = useSideStore((s) =>
    projectId != null && engine ? asideState(s.sides[progressKey(projectId, engine, extra)]) : 'none')
  const engineSessionId = useStore((s) => s.sessions[localId]?.engineSessionId ?? null)
  // A marca como está agora (outra tela pode tê-la mudado ou apagado com o menu aberto).
  const mark = useStore((s) => selection.markId === undefined || projectId == null || !engine ? undefined
    : s.marks[progressKey(projectId, engine, extra)]?.find((m) => m.id === selection.markId))
  const [asidePending, setAsidePending] = useState(false)
  const [markPending, setMarkPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const vivo = useRef(true)
  useEffect(() => {
    vivo.current = true
    return () => { vivo.current = false }
  }, [])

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
    sendAside(projectId, engine, actionMessage(id, text, t), ...at)
      .then(() => { if (vivo.current) onDone() })
      .catch((err: Error & { code?: string }) => {
        if (!vivo.current) return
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
        if (vivo.current) onDone()
        if (notify !== undefined) {
          useStore.getState().requestField(localId, {
            kind: 'send', text: actionMessage('doneNotify', notify, t), mode: actionMode('doneNotify'),
          })
        }
      })
      .catch((err: Error) => {
        if (!vivo.current) return
        setMarkPending(false)
        setError(t('selection.markFailed', { detail: err.message }))
      })
  }
  const newMark = (state: MarkState) => (pid: number) => createMessageMark(pid, localId, selection.entryKeys[0], {
    engine: engine ?? '', engineSessionId,
    quote: text, prefix: selection.prefix, suffix: selection.suffix, origin: 'message', state,
  })
  const markOff = projectId == null || !engine ? t('selection.reason.inputOff')
    : !engineSessionId ? t('selection.reason.noConversation') : tooLong(text)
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
      run: markAction((pid) => deleteMark(pid, mark.id, ...at)) }
    if (mark.state === 'done') {
      return [
        { key: 'markReopen', label: t('selection.menu.markReopen'), off: null,
          run: markAction((pid) => patchMark(pid, mark.id, { reopen: true }, ...at)) },
        remove,
      ]
    }
    const done = (pid: number) => patchMark(pid, mark.id, { state: 'done' }, ...at)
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
      { key: 'copy', label: t('selection.menu.copy'), off: null, run: () => { if(!hasOriginal(text)){ onDone(); void copyText(text); return }
        void originalText(text,localId).then(copyText).then(onDone,()=>setError(t('toolcall.unavailable'))) } },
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
      { key: 'approve', label: t('selection.menu.approve'), off: sendOff, run: send('approve') },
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
  return (
    <ActionPopup x={state.x} y={state.y} minWidth={200} label={t('selection.menu.label')}
                 groups={groups} error={error} onClose={onClose} />
  )
}
