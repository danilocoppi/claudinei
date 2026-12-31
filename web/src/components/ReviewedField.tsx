import { forwardRef, useImperativeHandle, useRef, type ComponentPropsWithoutRef, type ForwardedRef,
  type KeyboardEvent, type ClipboardEvent } from 'react'
import type en from '../i18n/en'
import { useStore } from '../store'
import { usePasteReview } from './usePasteReview'

type Review = { pasteField: keyof typeof en.pasteReview.fields; reviewKey: string | number; fieldDetail?: string }
type Options<T extends HTMLTextAreaElement | HTMLInputElement> = Review & {
  disabled?: boolean
  readOnly?: boolean
  onPaste?: (event: ClipboardEvent<T>) => void
  onKeyDown?: (event: KeyboardEvent<T>) => void
}

// O cartão privado P1 usará o elemento nativo com data-paste-policy="private".
// Nenhum atributo recebido do DOM pode desligar a revisão de um campo público.
function useReviewedField<T extends HTMLTextAreaElement | HTMLInputElement>(
  ref: ForwardedRef<T>, { reviewKey, pasteField, fieldDetail, disabled, readOnly, onPaste, onKeyDown }: Options<T>,
) {
  const area = useRef<T>(null)
  useImperativeHandle(ref, () => area.current!, [])
  const localId = useStore(s => [s.authStatus, s.me?.id, s.activeLocalId].join(':'))
  const review = usePasteReview({ area, localId, termKey: String(reviewKey), pasteField, fieldDetail, disabled: !!disabled || !!readOnly })
  const handlers = {
    ref: area,
    'data-paste-field': pasteField,
    'data-paste-pending': review.warning ? '' : undefined,
    onPaste(event: ClipboardEvent<T>) {
      if (readOnly || disabled || event.currentTarget.matches(':disabled, [readonly]')) return
      if (review.warning) review.dismiss()
      if (event.clipboardData?.files?.length && onPaste) { review.markPaste(); return onPaste(event) }
      if (review.inspect(event) !== null) onPaste?.(event)
    },
    onKeyDown(event: KeyboardEvent<T>) {
      if (event.key === 'Escape' && review.warning) {
        event.preventDefault()
        event.stopPropagation()
        review.cancel()
      } else onKeyDown?.(event)
    },
  }
  return { handlers, warning: review.warning }
}

export const ReviewedTextarea = forwardRef<HTMLTextAreaElement, ComponentPropsWithoutRef<'textarea'> & Review>(
  function ReviewedTextarea({ reviewKey, pasteField, fieldDetail, ...props }, ref) {
    const { handlers, warning } = useReviewedField(ref, { reviewKey, pasteField, fieldDetail, ...props })
    return <><textarea {...props} {...handlers} />{warning}</>
  },
)

export const ReviewedInput = forwardRef<HTMLInputElement, ComponentPropsWithoutRef<'input'> & Review>(
  function ReviewedInput({ reviewKey, pasteField, fieldDetail, ...props }, ref) {
    const { handlers, warning } = useReviewedField(ref, { reviewKey, pasteField, fieldDetail, ...props })
    return <><input {...props} {...handlers} />{warning}</>
  },
)
