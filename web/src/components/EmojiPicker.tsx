import { useTranslation } from 'react-i18next'
import Picker, { Categories, EmojiStyle, Theme, type EmojiClickData } from 'emoji-picker-react'

/** `inline`: já está dentro de um modal (o seletor com abas) e não deve criar outro. */
export function EmojiPicker({ onSelect, onClose, inline }: {
  onSelect: (emoji: string) => void
  onClose: () => void
  inline?: boolean
}) {
  const {t} = useTranslation()
  const labels = t('icons.categories').split(',')
  const categories = Object.values(Categories).filter(c => c !== Categories.CUSTOM)
    .map((category,i) => ({category, name: labels[i]}))
  const light = getComputedStyle(document.documentElement).getPropertyValue('--scheme').trim() === 'light'
  const picker = (
    <Picker
      emojiStyle={EmojiStyle.NATIVE}
      theme={light ? Theme.LIGHT : Theme.DARK}
      width={inline ? '100%' : 350}
      height="min(52vh, 450px)"
      categories={categories}
      previewConfig={{showPreview:false}}
      searchPlaceholder={t('icons.emojiSearch')}
      onEmojiClick={(data: EmojiClickData) => { onSelect(data.emoji); onClose() }}
    />
  )
  if (inline) return <div style={{ minWidth: 0, overflow: 'auto', fontFamily: 'var(--emoji)' }}>{picker}</div>
  return (
    <div className="modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div onClick={(e) => e.stopPropagation()} style={{ fontFamily: 'var(--emoji)' }}>{picker}</div>
    </div>
  )
}
