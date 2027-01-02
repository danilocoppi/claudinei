/**
 * NADA SE DECIDE SEM O PEDIDO À VISTA. O foco fica no botão enquanto a tela rola, e o Enter, o
 * Espaço e o leitor de tela o alcançam lá fora; `pointer-events` só barra o ponteiro. Por isso a
 * conferência é no instante do gesto, na captura, num lugar só por tela: a área dos cartões do
 * chat, Precisa de mim, a coluna do navegador e o controle remoto. O gesto que chega sem o
 * pedido à vista só o traz, com o foco e o texto no lugar; decidir pede outro, e a tecla presa
 * não conta como outro.
 *
 * Este arquivo entra na abertura da tela do celular, que tem limite de tamanho: aqui fica só o
 * que todas usam.
 */

/** O elemento está mesmo à vista ali? Conta a rolagem, o que ficou preso e um painel por cima. */
export function seen(e: Element, heights = [.5]) {
  const r = e.getBoundingClientRect()
  return heights.some((h) => over(e, r.left + Math.min(r.width / 2, 40), r.top + r.height * h))
}
/** Cortado pela borda, um botão ainda não está à vista. */
export const whole = (e: Element) => seen(e, [.2]) && seen(e, [.8])
function over(e: Element, x: number, y: number) {
  const top = document.elementFromPoint?.(x, y)
  return top === undefined || e.contains(top)
}

/** Enquanto os pedidos mudam de lugar, um gesto a caminho não pode acertar o vizinho. */
export function hold(el: HTMLElement, then?: () => void) {
  const mark = el.dataset.settling = String(performance.now())
  setTimeout(() => {
    if (el.dataset.settling !== mark) return
    delete el.dataset.settling
    then?.()
  }, 400)
}

/** Logo acima das ações está o fim do que elas decidem. Ações mais altas que meia tela não cabem com ele. */
export function context(card: Element, control: Element) {
  const foot = (control.closest('.qpanel__foot, footer, .wake-card__actions') ?? control.closest('.flow-answer button'))?.getBoundingClientRect()
  return !foot || foot.height > innerHeight / 2 || over(card, control.getBoundingClientRect().left + 20, foot.top - 24)
}

/**
 * `known` diz se o pedido do cartão está à vista para aquele botão (ou campo, no Enter).
 * O aviso ao leitor de tela vai no `[data-told]` do cartão ou, sem ele, no da tela.
 */
export function sight(root: HTMLElement, cards: string, known: (card: HTMLElement, control: HTMLElement, field: boolean, pointer: boolean) => boolean,
  bring = (card: HTMLElement, control: HTMLElement) => {
    card.scrollIntoView?.({ block: 'start' })
    if (!whole(control)) control.scrollIntoView?.({ block: 'nearest' })
  }) {
  const gate = (e: MouseEvent | KeyboardEvent) => {
    const at = e.target as HTMLElement, card = at.closest<HTMLElement>(cards), typed = 'key' in e
    // No motivo da negativa, o Enter quebra a linha; nos outros campos, envia.
    if (!card || typed && (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229 || at.matches('.pcard__deny'))) return
    const stop = () => { e.preventDefault(); e.stopPropagation() }
    if (typed && e.repeat) return stop()
    const field = typed && at.matches('textarea, input')
    // Num botão, o Enter vira o clique conferido aqui mesmo. Marcar uma opção não decide, e passa direto.
    const control = field ? at : typed ? null : at.closest<HTMLElement>('button, a, summary')
    // No vazio do próprio cartão também: no celular, é o toque que fecha o pedido recém-aberto.
    if ((control || at === card) && at.closest('[data-settling]')) return stop()
    if (!control) return
    // Ponteiro é o que diz onde tocou e acerta mesmo o botão ali; o resto precisa vê-lo.
    const pointer = !typed && e.detail > 0 && control.contains(document.elementFromPoint?.(e.clientX, e.clientY) ?? null)
    const told = card.querySelector<HTMLElement>('[data-told]') ?? root.parentElement?.querySelector<HTMLElement>('[data-told]')
    const ok = known(card, control, field, pointer) && (pointer || (field ? seen(control, [.15, .5, .85]) : whole(control)))
    // O espaço alternado faz o leitor repetir o mesmo aviso.
    if (told) told.textContent = ok ? '' : told.dataset.told + (told.textContent === told.dataset.told ? ' ' : '')
    if (ok) return
    stop()
    bring(card, control)
    hold(root)
  }
  root.addEventListener('click', gate, true)
  root.addEventListener('keydown', gate, true)
  return () => { root.removeEventListener('click', gate, true); root.removeEventListener('keydown', gate, true) }
}
