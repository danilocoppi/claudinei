import { terminalMention as marcaDe } from '../../shared/terminal-mentions'
export { marcaDe }

/**
 * O gatilho está logo antes do cursor?
 *
 * Exige que o `@@` comece palavra — sem isso, colar um e-mail com `@@` ou digitar
 * dentro de uma palavra abriria a lista no meio da frase, sem ninguém pedir.
 */
export function mentionAt(text: string, cursor: number, trigger: '@@' | '@!' | '@#' = '@@'): number | null {
  const ate = text.slice(0, cursor)
  if (!ate.endsWith(trigger)) return null
  const inicio = cursor - 2
  const anterior = inicio > 0 ? text[inicio - 1] : ' '
  return /[\s([{]/.test(anterior) ? inicio : null
}

/** Caminho explícito e durável no rascunho; aspas preservam espaços e acentos. */
export function applyFileMention(text: string, cursor: number, path: string): { text: string; cursor: number } {
  const start = mentionAt(text, cursor, '@!')
  if (start === null) return { text, cursor }
  const reference = `${JSON.stringify(`./${path}`)} `
  return { text: text.slice(0, start) + reference + text.slice(cursor), cursor: start + reference.length }
}

/** Tira o `@!` quando nada foi referenciado (abrir ou copiar o arquivo pelo seletor). */
export function dropFileMention(text: string, cursor: number): { text: string; cursor: number } {
  const start = mentionAt(text, cursor, '@!')
  if (start === null) return { text, cursor }
  return { text: text.slice(0, start) + text.slice(cursor), cursor: start }
}

/** Troca o `@@` ou `@#` pela referência, e devolve onde o cursor deve ficar. */
export function applyMention(
  text: string, cursor: number, nome: string, engine?: string, projectId?: number, tab?:import('../../shared/terminal-mentions').MentionTab,
): { text: string; cursor: number } {
  const inicio = mentionAt(text, cursor) ?? (engine ? mentionAt(text, cursor, '@#') : null)
  if (inicio === null) return { text, cursor }
  // Espaço no fim: quem escolheu um terminal vai continuar a frase, e ter de
  // digitar o espaço à mão seria uma cerimônia por escolha.
  const marca = `${marcaDe(nome, engine, projectId,tab)} `
  return {
    text: text.slice(0, inicio) + marca + text.slice(cursor),
    cursor: inicio + marca.length,
  }
}

/**
 * Filtra a lista pelo que se digitou na busca.
 *
 * Sem acento e sem caixa: procurar "sessao" tem de achar "Sessão", senão o campo
 * de busca só serve para quem já sabe escrever o nome exatamente como está.
 */
const dobra = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

/**
 * O nome atende à busca? Cada palavra digitada tem de aparecer em ALGUM lugar do
 * nome, em qualquer ordem: "adm vaexa" acha "Vaexa - Admin". Busca vazia aceita tudo.
 *
 * É a regra única do `@@` e da busca da lateral — procurar um terminal não pode
 * dar resultados diferentes conforme o lugar onde se procura.
 */
export function matchesSearch(nome: string, busca: string): boolean {
  const q = dobra(busca.trim())
  if (!q) return true
  const n = dobra(nome)
  return q.split(/\s+/).every((p) => n.includes(p))
}

export function filterTerminals<T extends { name: string }>(itens: T[], busca: string): T[] {
  if (!busca.trim()) return itens
  return itens.filter((i) => matchesSearch(i.name, busca))
}
