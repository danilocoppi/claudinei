import { useMemo, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useRefChips, type RefChip } from '../chat/refChips'
import { ViewportPopover } from './ViewportPopover'

const NENHUMA: RefChip[] = []
const LABEL_MAX = 40

/** As primeiras palavras do trecho, até 40 caracteres, com `…` quando corta. */
function chipLabel(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= LABEL_MAX) return flat
  const cut = flat.slice(0, LABEL_MAX)
  // Corta na última palavra inteira, se ela não deixar o rótulo curto demais.
  const space = cut.lastIndexOf(' ')
  return `${(space >= LABEL_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}…`
}

/**
 * As etiquetas de "Conversar sobre" do terminal, acima do campo: as primeiras
 * palavras do trecho, o trecho inteiro no `title` e um × para tirar. No
 * celular não há `title`: o clique (ou toque) na etiqueta abre um balão com o
 * trecho inteiro.
 */
export function RefChips({ localId }: { localId: string }) {
  const { t } = useTranslation()
  const chips = useRefChips((s) => s.chips[localId] ?? NENHUMA)
  const remove = useRefChips((s) => s.remove)
  const [aberta, setAberta] = useState<{ id: string; el: HTMLElement } | null>(null)
  // Objeto estável por âncora: o ViewportPopover refaz a posição quando a ref muda.
  const anchorRef = useMemo(() => ({ current: aberta?.el ?? null }) as RefObject<HTMLElement>, [aberta?.el])
  const chipAberta = aberta ? chips.find((c) => c.id === aberta.id) : undefined

  if (!chips.length) return null
  return (
    <div className="ref-chips" role="list" aria-label={t('selection.chips.list')}>
      {chips.map((c) => (
        <span key={c.id} className="ref-chip" role="listitem" title={c.text} data-testid="ref-chip">
          <button
            type="button"
            className="ref-chip__label"
            data-testid="ref-chip-label"
            aria-expanded={aberta?.id === c.id}
            onClick={(e) => {
              const el = e.currentTarget.parentElement as HTMLElement
              setAberta((a) => (a?.id === c.id ? null : { id: c.id, el }))
            }}
            onKeyDown={(e) => { if (e.key === 'Escape' && aberta) { e.stopPropagation(); setAberta(null) } }}
          >
            {chipLabel(c.text)}
          </button>
          <button
            type="button"
            className="ref-chip__x"
            aria-label={t('selection.chips.remove')}
            onClick={() => {
              if (aberta?.id === c.id) setAberta(null)
              remove(localId, c.id)
            }}
          >
            ×
          </button>
        </span>
      ))}
      {chipAberta && createPortal(
        // Mesmo padrão dos menus `.sess-pop`: o clique fora fecha, e nada anima.
        <div className="sess-pop__overlay" onClick={() => setAberta(null)}>
          <ViewportPopover x={0} y={0} minWidth={200} width={420} anchorRef={anchorRef} placement="top">
            <div className="ref-chip__full" data-testid="ref-chip-full">{chipAberta.text}</div>
          </ViewportPopover>
        </div>,
        document.body,
      )}
    </div>
  )
}
