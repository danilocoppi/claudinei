import { useCallback, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react'

/** Enquanto os cartões mudam de lugar, um clique a caminho não pode acertar o vizinho. */
const SETTLE_MS = 400

/**
 * Tudo o que fica entre a conversa e o campo: pedidos do agente, avisos da sessão e a
 * fila, numa área só. Ela cede altura antes do campo e da conversa e é a única que rola;
 * em cada cartão, o título e as decisões ficam presos às bordas dela (ver `.chat-dock`).
 *
 * Quando os cartões não cabem juntos, uma linha no alto lista todos, com o prazo ou a
 * hora de cada um, e leva até eles: nada fica escondido sem aviso. Cada cartão se
 * apresenta por `data-dock` (o rótulo ou o símbolo dele), `data-word` (a palavra que
 * acompanha o símbolo quando há largura), `data-note` (prazo, hora, quantidade) e
 * `.dock-title` (o nome por extenso).
 *
 * Ao sair o cartão que tinha o foco, ele passa ao cartão que ficou no lugar — nunca a um
 * botão, para um Enter repetido não decidir nada — ou, sem nenhum, ao campo.
 */
export function ChatDock({ children }: { children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null)
  const focused = useRef<{ card: HTMLElement; at: number } | null>(null)
  const [index, setIndex] = useState('')
  const cardsOf = () => [...list.current!.querySelectorAll<HTMLElement>('[data-dock]')]
  const enter = useCallback((card: HTMLElement) => {
    card.tabIndex = -1
    card.focus({ preventScroll: true })
    card.scrollIntoView?.({ block: 'nearest' })
  }, [])

  useLayoutEffect(() => {
    const el = list.current!, room = el.parentElement!.parentElement!
    let timer: ReturnType<typeof setTimeout> | undefined
    let before = cardsOf()
    const read = () => {
      const cards = cardsOf()
      // A conversa só reserva altura quando há cartões disputando com ela.
      room.toggleAttribute('data-docked', el.childElementCount > 0)
      const crowded = cards.length > 1 && el.scrollHeight > el.clientHeight + 2
      setIndex(crowded ? JSON.stringify(cards.map((c) => [c.dataset.dock, c.dataset.word ?? '', c.dataset.note ?? '',
        (c.querySelector('.dock-title') ?? c).textContent!.trim().slice(0, 90)])) : '')
    }
    const changed = () => {
      const cards = cardsOf()
      if (cards.length !== before.length || cards.some((c, i) => c !== before[i])) {
        before = cards
        el.dataset.settling = ''
        clearTimeout(timer)
        const gone = focused.current
        const follow = () => {
          if (!gone || el.contains(gone.card) || document.activeElement !== document.body) return
          focused.current = null
          const left = cardsOf(), next = left[Math.min(gone.at, left.length - 1)]
          // No toque o campo não recebe o foco: ele abriria o teclado.
          if (next) enter(next)
          else if (!window.matchMedia?.('(hover: none)').matches) room.querySelector<HTMLElement>('.chat-compose__area')?.focus({ preventScroll: true })
        }
        follow()
        // De novo no fim: o segundo clique de um duplo cai no vazio e leva o foco embora.
        timer = setTimeout(() => { delete el.dataset.settling; follow() }, SETTLE_MS)
      }
      read()
    }
    read()
    const nodes = new MutationObserver(changed)
    nodes.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-note'] })
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read)
    sizes?.observe(el)
    return () => { nodes.disconnect(); sizes?.disconnect(); clearTimeout(timer); room.removeAttribute('data-docked') }
  }, [enter])

  const onFocus = (e: FocusEvent) => {
    const card = (e.target as HTMLElement).closest<HTMLElement>('[data-dock]')
    focused.current = card && { card, at: cardsOf().indexOf(card) }
  }
  // Quem sai por vontade própria não é puxado de volta; o cartão que some não avisa aqui.
  const onBlur = (e: FocusEvent) => { if (e.relatedTarget) focused.current = null }

  return (
    <div className="chat-dock" onFocus={onFocus} onBlur={onBlur}>
      {index && <div className="chat-dock__index">
        {(JSON.parse(index) as [string, string, string, string][]).map(([label, word, note, name], i) => (
          <button key={i} type="button" title={name} aria-label={[name, note].filter(Boolean).join(' · ')} onClick={() => { const card = cardsOf()[i]; if (card) enter(card) }}>
            <span>{label}</span>{word && <span className="chat-dock__word">{word}</span>}{note && <small>{note}</small>}
          </button>
        ))}
      </div>}
      <div className="chat-dock__list" ref={list}>{children}</div>
    </div>
  )
}
