import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'

/**
 * O que se lê do endereço sem tocar nele. A origem é o que diz em que site se está: fica inteira e,
 * se não couber, perde o começo, porque quem manda no site é o fim do nome. O `https` é o esperado e
 * sai; o `http` aparece. Endereço sem site (`about:`, `data:`) não finge ter um.
 */
export function addressParts(url: string): { scheme: string; origin: string; rest: string } {
  const none = { scheme: '', origin: '', rest: url }
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return none
    return { scheme: u.protocol === 'http:' ? 'http://' : '', origin: u.host, rest: (u.pathname + u.search + u.hash).replace(/^\/$/, '') }
  } catch { return none }
}

/**
 * O endereço da página. Parado, mostra a origem em destaque e o caminho até onde couber. Com o foco,
 * vira o endereço inteiro, na largura da faixa e em quantas linhas precisar, por cima dos botões e do
 * que vem abaixo: nada na página muda de lugar. O valor é sempre o endereço completo, para o leitor de tela e para copiar.
 */
export function AddressField({ url, loading, onGo }: { url: string; loading?: boolean; onGo(url: string): void }) {
  const { t } = useTranslation()
  /** O endereço em edição (null: o da página). */
  const [draft, setDraft] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  /** O toque que trouxe o foco: ao soltar, seleciona tudo, como no navegador. */
  const fresh = useRef(false)
  const value = draft ?? url
  useLayoutEffect(() => {
    const el = ref.current!
    el.style.height = ''
    if (open) el.style.height = el.scrollHeight + el.offsetHeight - el.clientHeight + 'px'
  }, [open, value])

  const go = (text: string) => { if (text.trim()) onGo(text.trim()); ref.current!.blur() }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter') { e.preventDefault(); go(value) } else if (e.key === 'Escape') ref.current!.blur()
  }
  const { scheme, origin, rest } = addressParts(url)
  return (
    <div className="browser-addr" data-empty={!url || undefined}>
      <textarea ref={ref} rows={1} className="browser-head__addr" aria-label={t('browser.address')} title={url} aria-busy={loading || undefined}
                spellCheck={false} autoComplete="off" autoCapitalize="none" autoCorrect="off" inputMode="url" enterKeyHint="go" value={value}
                onChange={(e) => {
                  const text = e.target.value.replace(/[\r\n]+/g, '')
                  setDraft(text)
                  // Teclado virtual que não manda o Enter como tecla: ele chega como quebra de linha.
                  if (/^insert(LineBreak|Paragraph)$/.test((e.nativeEvent as InputEvent).inputType)) go(text)
                }}
                onKeyDown={onKeyDown} onPointerDown={() => { fresh.current = document.activeElement !== ref.current }}
                onClick={(e) => { if (fresh.current && e.currentTarget.selectionStart === e.currentTarget.selectionEnd) e.currentTarget.select(); fresh.current = false }}
                onFocus={(e) => { setOpen(true); if (!fresh.current) e.currentTarget.select() }} onBlur={() => { setOpen(false); setDraft(null) }} />
      <span className="browser-addr__shown" aria-hidden="true">
        {scheme && <span>{scheme}</span>}
        {origin && <b className="browser-addr__origin"><bdi>{origin}</bdi></b>}
        <span className="browser-addr__rest">{rest}</span>
      </span>
    </div>
  )
}
