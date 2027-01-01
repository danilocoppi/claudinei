import { useCallback, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

/** Enquanto os cartões mudam de lugar, um gesto a caminho não pode acertar o vizinho. */
const SETTLE_MS = 400
/** Nos pedidos (licença, pergunta, login no site, terminal offline): o que diz qual é, e o que decide. */
const HEAD = '.qpanel__head, .browser-login > legend, .wake-card__title'
const FOOT = '.qpanel__foot, .browser-login footer, .wake-card__actions'

/** O que está mesmo à vista ali: conta a rolagem, os títulos presos e um painel por cima. */
function seen(e: Element, heights = [.5]) {
  const r = e.getBoundingClientRect()
  return heights.some((h) => {
    const top = document.elementFromPoint?.(r.left + Math.min(r.width / 2, 40), r.top + r.height * h)
    return top === undefined || e.contains(top)
  })
}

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
 * Nada se decide sem o pedido à vista, e quem confere é a área, no instante do gesto: o foco
 * fica no botão enquanto ela rola, e o Enter, o Espaço e o leitor de tela o alcançam lá. O
 * gesto que chega assim só traz o pedido; decidir pede outro. "Precisa de mim" usa os mesmos
 * cartões fora daqui e não passa por isto.
 *
 * Ao sair o cartão que tinha o foco, ele passa ao cartão que ficou no lugar — nunca a um
 * botão, para um Enter repetido não decidir nada — ou, sem nenhum, ao campo.
 */
export function ChatDock({ children }: { children: ReactNode }) {
  const { t } = useTranslation()
  const list = useRef<HTMLDivElement>(null)
  const focused = useRef<{ card: HTMLElement; at: number } | null>(null)
  const bring = useRef<(card: HTMLElement, control: HTMLElement) => void>()
  const [index, setIndex] = useState('')
  const [refused, setRefused] = useState(0)
  const cardsOf = () => [...list.current!.querySelectorAll<HTMLElement>('[data-dock]')]
  const enter = useCallback((card: HTMLElement) => {
    card.tabIndex = -1
    card.focus({ preventScroll: true })
    card.scrollIntoView?.({ block: 'start' })
  }, [])

  useLayoutEffect(() => {
    const el = list.current!, room = el.parentElement!.parentElement!
    let timer: ReturnType<typeof setTimeout> | undefined
    let before = cardsOf()
    // Um pedido só se decide com o título e um pedaço do conteúdo dele à vista: sem isso, o
    // rodapé preso de um cartão que mal apareceu ofereceria "Permitir" sem dizer o quê.
    // Onde os três não cabem juntos (celular deitado, teclado aberto), o rodapé se solta e vem
    // depois do conteúdo: preso, ele o esconderia, e o pedido nunca estaria à vista.
    const open = () => {
      const box = el.getBoundingClientRect()
      for (const card of cardsOf()) {
        const head = card.querySelector<HTMLElement>(HEAD), foot = card.querySelector<HTMLElement>(FOOT)
        if (!head || !foot) continue
        const r = card.getBoundingClientRect(), need = head.offsetHeight + foot.offsetHeight + 32, tight = box.height < need + 16
        card.toggleAttribute('data-tight', tight)
        card.toggleAttribute('data-ready', tight
          ? Math.min(foot.getBoundingClientRect().top, box.bottom) - Math.max(head.getBoundingClientRect().bottom, box.top) >= Math.max(0, Math.min(12, box.height - head.offsetHeight - 52))
          : Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top) >= Math.min(r.height - 1, need))
      }
    }
    bring.current = (card, control) => {
      card.scrollIntoView?.({ block: 'start' })
      open()
      if (!seen(control)) { control.scrollIntoView?.({ block: 'nearest' }); open() }
    }
    const hold = (then?: () => void) => {
      el.dataset.settling = ''
      clearTimeout(timer)
      timer = setTimeout(() => { delete el.dataset.settling; then?.() }, SETTLE_MS)
    }
    const gate = (e: MouseEvent | KeyboardEvent) => {
      const typed = 'key' in e, at = e.target as HTMLElement
      if (typed && (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229)) return
      const stop = () => { e.preventDefault(); e.stopPropagation() }
      // No motivo da negativa, o Enter quebra a linha; nos outros campos, envia. Num botão ele
      // vira o clique conferido abaixo. Presa, a tecla nunca conta como outro gesto.
      if (typed && at.matches('.pcard__deny')) return
      if (typed && e.repeat) return stop()
      const field = typed && at.matches('textarea, input')
      if (typed && !field) return
      // Marcar uma opção não decide, e passa direto.
      const control = field ? at : at.closest<HTMLElement>('button, a, summary'), card = at.closest<HTMLElement>('[data-dock]')
      if (!control) return
      if (el.dataset.settling !== undefined) return stop()
      if (!card) return
      open()
      // Ponteiro é o que diz onde tocou e acerta mesmo o botão ali; o resto precisa vê-lo.
      const foot = card.querySelector(FOOT), pointer = !typed && e.detail > 0 && control.contains(document.elementFromPoint?.(e.clientX, e.clientY) ?? null)
      const visible = pointer || seen(control, field ? [.15, .5, .85] : undefined)
      const known = !foot || !field && !foot.contains(control) || card.hasAttribute('data-ready') && (pointer || seen(card.querySelector('.dock-title')!))
      if (visible && known) return setRefused(0)
      stop()
      bring.current!(card, control)
      hold()
      setRefused((n) => n + 1)
    }
    const read = () => {
      const cards = cardsOf()
      open()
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
        measure()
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
        hold(follow)
      }
      read()
    }
    // Os cartões também são medidos: um que cresce empurra os outros sem rolagem nenhuma.
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read)
    const measure = () => { sizes?.disconnect(); sizes?.observe(el); for (const card of before) sizes?.observe(card) }
    read()
    measure()
    const nodes = new MutationObserver(changed)
    nodes.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-note'] })
    el.addEventListener('scroll', open, { passive: true })
    // Na captura, antes do cartão: um lugar só para todos eles e para qualquer forma de acionar.
    el.addEventListener('click', gate, true)
    el.addEventListener('keydown', gate, true)
    return () => { el.removeEventListener('scroll', open); el.removeEventListener('click', gate, true); el.removeEventListener('keydown', gate, true); nodes.disconnect(); sizes?.disconnect(); clearTimeout(timer); room.removeAttribute('data-docked') }
  }, [enter])

  const onFocus = (e: FocusEvent) => {
    const card = (e.target as HTMLElement).closest<HTMLElement>('[data-dock]')
    focused.current = card && { card, at: cardsOf().indexOf(card) }
    // O Tab chega pelo rodapé: traz o pedido inteiro, para se ler antes de decidir.
    if (card && e.target !== card && card.querySelector(FOOT) && !card.hasAttribute('data-ready')) bring.current!(card, e.target as HTMLElement)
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
      <span className="chat-dock__told" aria-live="polite">{refused > 0 && <span key={refused}>{t('chat.dockUnseen')}</span>}</span>
    </div>
  )
}
