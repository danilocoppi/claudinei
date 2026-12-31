import type en from '../i18n/en'
import { useId, useLayoutEffect, useRef, useState, type ClipboardEvent, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { isLargePaste, pasteFileName } from '../paste'
import { detectPasteCredentials, type CredentialType } from '../pasteCredentials'

type Field = HTMLTextAreaElement | HTMLInputElement
type Held = { raw?: string; clean?: string; plain: boolean }
type Notice = { sequence: number; large: boolean; types: CredentialType[]; count: number; partial: boolean; failed: boolean; canOverride: boolean }

/** O original fica só nesta ref. Nem o estado do editor nem o aviso recebem a colagem pendente. */
export function usePasteReview({
  area, localId, termKey, disabled, insert, attach, pasteField = 'chat', fieldDetail,
}: {
  area: RefObject<Field>
  pasteField?: keyof typeof en.pasteReview.fields
  fieldDetail?: string
  localId: string
  termKey: string | null
  text?: string
  disabled: boolean
  attach?: (file: File) => void
  insert?: (text: string, cursor: number) => void
}) {
  const { t } = useTranslation()
  const id = useId()
  const sequence = useRef(0)
  const held = useRef<Held | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const dismiss = () => {
    held.current = null
    setNotice(null)
  }
  // Uma mudança no rascunho (como o fim de outro upload) preserva o aviso.
  useLayoutEffect(() => {
    if (held.current) dismiss()
  }, [localId, termKey, disabled])
  useLayoutEffect(() => () => { held.current = null }, [])

  const attachLarge = (value: string) => {
    if (!attach || !isLargePaste(value)) return false
    attach(new File([value], pasteFileName(), { type: 'text/plain' }))
    return true
  }

  const check = (read: () => string, plain: boolean): string | null => {
    let raw: string | undefined
    try {
      raw = read()
      const result = detectPasteCredentials(raw)
      if (!result.ranges.length && !result.partial) return raw
      held.current = { raw, clean: result.text, plain }
      setNotice({
        sequence: ++sequence.current, large: !plain && isLargePaste(raw),
        types: [...new Set(result.ranges.map(range => range.type))], count: result.ranges.length,
        partial: result.partial, failed: false, canOverride: true,
      })
    } catch {
      // A própria exceção pode conter o valor. Não registrar nem interpolar a mensagem.
      held.current = { raw, plain }
      setNotice({ sequence: ++sequence.current, large: !plain && !!raw && isLargePaste(raw),
        types: [], count: 0, partial: false, failed: true, canOverride: raw !== undefined })
    }
    return null
  }

  // Em alguns teclados o navegador só entrega beforeinput. Não consultar
  // navigator.clipboard nem guardar o evento. Um paste comum pode precedê-lo.
  const checked = useRef<ReturnType<typeof setTimeout>>()
  const markPaste = () => {
    // O Chrome pode executar microtarefas entre paste e beforeinput. O sinal
    // só vale para o próximo evento na mesma tarefa, inclusive sem text/plain.
    clearTimeout(checked.current)
    checked.current = setTimeout(() => { checked.current = undefined }, 0)
  }
  useLayoutEffect(() => () => { clearTimeout(checked.current); checked.current = undefined }, [localId, termKey, disabled])
  const inspect = (event: ClipboardEvent<Field>, plain = !attach) => {
    if (disabled || event.currentTarget?.matches(':disabled, [readonly]')) return null
    const raw = check(() => event.clipboardData.getData('text/plain'), plain)
    if (raw === null) {
      event.preventDefault()
      event.stopPropagation?.()
    } else markPaste()
    return raw
  }
  useLayoutEffect(() => {
    const el = area.current
    if (!el || disabled) return
    const before = (event: Event) => {
      const e = event as InputEvent
      if (e.inputType !== 'insertFromPaste' || el.matches(':disabled, [readonly]')) return
      const afterPaste = checked.current !== undefined
      clearTimeout(checked.current)
      checked.current = undefined
      if (held.current) dismiss()
      if (afterPaste && !e.data && !e.dataTransfer) return
      const raw = check(() => {
        const value = e.data || e.dataTransfer?.getData('text/plain')
        if (!value) throw new Error()
        return value
      }, !attach)
      if (raw !== null) return
      e.preventDefault()
      e.stopImmediatePropagation()
      // Se o navegador ignorar preventDefault, restaurar antes do onChange.
      if (!e.cancelable) {
        const previous = el.value
        const start = el.selectionStart, end = el.selectionEnd
        const restore = (input: Event) => {
          if ((input as InputEvent).inputType !== 'insertFromPaste') return
          input.stopImmediatePropagation()
          el.value = previous
          el.setSelectionRange(start, end)
        }
        el.addEventListener('input', restore, { once: true, capture: true })
        setTimeout(() => el.removeEventListener('input', restore, true), 0)
      }
    }
    el.addEventListener('beforeinput', before)
    return () => el.removeEventListener('beforeinput', before)
  })

  const resolve = (choice: 'cancel' | 'clean' | 'raw') => {
    const pending = held.current
    dismiss()
    const field = area.current
    if (!pending || disabled || !field) return
    const { selectionStart: start, selectionEnd: end, value: text } = field
    if (start == null || end == null) return
    field.focus({ preventScroll: true })
    field.setSelectionRange(start, end)
    if (choice === 'cancel') return
    const chosen = pending[choice]
    if (!chosen || (!pending.plain && attachLarge(chosen))) return
    let value = chosen.replace(/\r\n?/g, '\n')
    if (field instanceof HTMLInputElement) value = value.replaceAll('\n', '')
    if (field.maxLength >= 0) {
      const limit = Math.max(0, field.maxLength - text.length + end - start)
      value = value.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '')
    }
    if (!value) return
    // Só o texto aprovado entra no histórico nativo de desfazer do textarea.
    if (document.activeElement === field && document.execCommand?.('insertText', false, value)) return
    const next = text.slice(0, start) + value + text.slice(end)
    const cursor = start + value.length
    if (next === text) area.current?.setSelectionRange(cursor, cursor)
    else if (insert) insert(next, cursor)
    else {
      field.setRangeText(value, start, end, 'end')
      field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
    }
  }
  const cancel = () => resolve('cancel')
  const warning = notice && (
    <div key={notice.sequence} className="paste-review" role="group" tabIndex={-1} onClick={e => {
      e.preventDefault()
      e.stopPropagation()
      if (!(e.target as Element).closest('button')) e.currentTarget.focus({preventScroll:true})
    }} aria-labelledby={id} onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Escape') { event.preventDefault(); cancel() }
    }}>
      <div id={id} role="alert">
        <strong>{t(`pasteReview.fields.${pasteField}`)}{fieldDetail && ' ' + fieldDetail} · </strong>
        {notice.count > 0 && <strong>{t('pasteReview.found', { count: notice.count })} ({notice.types.map(type =>
          t(`pasteReview.types.${type}`)).join(', ')}). </strong>}
        {t(notice.failed ? 'pasteReview.failed' : notice.partial ? 'pasteReview.partial' : 'pasteReview.check')}
        {notice.large && ' ' + t('pasteReview.attachment')}
      </div>
      <div className="paste-review__actions">
        <button type="button" className="ghost" autoFocus onClick={cancel}>{t('common.cancel')}</button>
        {!notice.failed && <button type="button" onClick={() => resolve('clean')}>
          {t(notice.partial ? 'pasteReview.cleanPartial' : 'pasteReview.clean')}
        </button>}
        {notice.canOverride && <button type="button" className="ghost" onClick={() => resolve('raw')}>
          {t('pasteReview.override')}
        </button>}
      </div>
    </div>
  )
  return { inspect, attachLarge, warning, cancel, dismiss, markPaste }
}
