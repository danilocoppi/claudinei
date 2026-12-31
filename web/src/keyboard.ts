import type { ShortcutScope } from './shortcuts/registry'
import type { KeyLike } from './shortcuts/combo'
// Ciclo só de funções (active.ts usa o inScope daqui): nada roda ao carregar.
import { matchShortcut } from './shortcuts/active'

/**
 * Um campo de digitação que não é o do chat. Com o foco nele, os atalhos globais
 * do chat (as combinações do microfone e do enviar) são desse campo — a busca da
 * lateral, um modal, o editor de arquivo, o terminal — e não fazem nada no chat.
 */
export function isForeignField(target: EventTarget | null, own: HTMLElement | null): boolean {
  if (!(target instanceof HTMLElement) || target === own) return false
  return /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || !!target.closest('[contenteditable]:not([contenteditable="false"])')
}

/**
 * O foco está no terminal interativo (o xterm recebe as teclas num textarea
 * dentro de `.xterm`). Lá as teclas são do shell ou do programa que roda nele:
 * a combinação do Zen, por exemplo, é do TUI, não da página.
 */
export function isTerminalTarget(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('.xterm')
}

/**
 * Um modal aberto na página: o `.modal-overlay` dos modais do app ou um
 * `[aria-modal="true"]` (o desfazer, o agendamento). O `[role="dialog"]` sozinho
 * não conta: o menu de menção de arquivo é um diálogo não modal, preso ao campo,
 * e contá-lo fecharia a página enquanto ele está aberto.
 */
export function modalOpen(target: EventTarget | null = null): boolean {
  const doc = target instanceof Node ? target.ownerDocument ?? document : document
  return doc.querySelector('.modal-overlay, [aria-modal="true"]') !== null
}

/**
 * Foco num modal (o `.modal-overlay` dos modais do app ou um diálogo) ou um modal
 * aberto na página com o foco fora dele. Vários modais não puxam o foco para
 * dentro (o ConfirmDialog, por exemplo): ele fica no botão que os abriu ou cai no
 * body, e a tecla continua sendo do modal — o que está atrás saiu da vista.
 */
function inModal(target: EventTarget | null): boolean {
  return (target instanceof Element && !!target.closest('.modal-overlay, [role="dialog"], [aria-modal="true"]'))
    || modalOpen(target)
}

/** Foco num modal ou no terminal interativo (o `.xterm` ou o `[data-terminal]` que o envolve). */
function inModalOrTerminal(target: EventTarget | null): boolean {
  return inModal(target) || (target instanceof Element && !!target.closest('.xterm, [data-terminal]'))
}

/** O foco está no campo de mensagem (sem campo montado, nunca). */
function isChatInput(target: EventTarget | null, chatInput: HTMLElement | null): boolean {
  return chatInput !== null && target === chatInput
}

/**
 * Campo de mensagem ou fora de qualquer outro campo de texto e de modal. Com o
 * foco num diálogo (inclusive num botão dele), ou com um modal aberto na página,
 * a tecla é do modal: o enviar e o microfone do chat não agem. O terminal fora de
 * campo continua valendo.
 */
function inPage(target: EventTarget | null, chatInput: HTMLElement | null): boolean {
  // Nem o campo de mensagem vale com um modal aberto: o diálogo não prende o foco
  // e o Shift+Tab o leva ao campo, de onde o envio sairia por trás dele.
  if (isChatInput(target, chatInput)) return !modalOpen(target)
  return !isForeignField(target, chatInput) && !inModal(target)
}

/** Como a página, e fora de modal e do terminal: a regra de sempre da busca. */
function inConversation(target: EventTarget | null, chatInput: HTMLElement | null): boolean {
  return isChatInput(target, chatInput) || (!isForeignField(target, chatInput) && !inModalOrTerminal(target))
}

/** Fora de qualquer campo de texto, inclusive o de mensagem. */
function outsideFields(target: EventTarget | null): boolean {
  return !isForeignField(target, null)
}

/**
 * O foco está onde o atalho do escopo escuta (ver `ShortcutScope` no registro).
 * Só o foco: o que depende do estado (o aviso do desfazer na tela, o uso só para
 * administrador, a barra de busca já aberta) fica com quem escuta.
 */
export function inScope(scope: ShortcutScope, target: EventTarget | null, chatInput: HTMLElement | null): boolean {
  // Com dois campos, só o que tem foco pode consumir um atalho de conversa.
  if (chatInput?.closest('.main--split') && target !== chatInput) return false
  switch (scope) {
    case 'field': return isChatInput(target, chatInput)
    case 'page': return inPage(target, chatInput)
    case 'conversation': return inConversation(target, chatInput)
    case 'outsideFields': return outsideFields(target)
    case 'outsideFieldsAndModals': return outsideFields(target) && !inModal(target)
    case 'allButTerminal': return !isTerminalTarget(target)
  }
}

/**
 * O atalho da busca (`chat.find`, Mod+F por padrão) abre a busca do Claudinei?
 * Só com o foco no chat, no campo de mensagem (`chatInput`: o campo faz parte do
 * chat, exceção ao isForeignField) ou em nada — o escopo `conversation`. Em outro
 * campo de texto, num modal, no editor de arquivo ou no terminal interativo, a
 * tecla é do navegador. Com a barra já aberta, também: o segundo aperto cai na
 * busca do navegador.
 */
export function shouldOpenFind(
  e: KeyLike & Pick<KeyboardEvent, 'target'>,
  chatInput: HTMLElement | null,
  barOpen: boolean,
): boolean {
  return !barOpen && matchShortcut(e, 'chat.find') && inScope('conversation', e.target, chatInput)
}
