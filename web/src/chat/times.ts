import { parseStamp } from '../coldCache'
import type { TFunction } from 'i18next'
import type { ChatItem } from '../types'
import type { ChatRow as ChatNode } from './rows'
import { isEditableUserText } from './history'
import { keyPos } from './reconcile'

/**
 * A hora na conversa: os rótulos, e o que se calcula da lista inteira (as linhas
 * de dia e a duração de cada turno). Tudo sai do `at` dos itens, no fuso do
 * aparelho; nada aqui usa relógio próprio nem se atualiza sozinho.
 */

/** O que mostra a hora e o dia: fica fora da busca e da seleção (o CSS tira da cópia). */
export const TIME_SELECTOR = '.msg-time, .chat-day'

/** Duração menor que isto não diz nada. */
const MIN_TOOK_MS = 1000

/** O fim do turno vem do banco em segundos inteiros: o último texto pode ser até 1 s depois dele. */
export const STAMP_STEP_MS = 1000

/** Uma hora que o `Date` aceita. Fora disso (linha ruim, servidor antigo), formatar lança erro: conta como hora nenhuma. */
export function isTime(at: number | undefined): at is number {
  return at !== undefined && Math.abs(at) <= 8.64e15
}

interface Formats { date: Intl.DateTimeFormat; time: Intl.DateTimeFormat; full: Intl.DateTimeFormat; day: Intl.DateTimeFormat; weekday: Intl.DateTimeFormat; weekdayYear: Intl.DateTimeFormat }
// Criar um `Intl.DateTimeFormat` custa bem mais que usá-lo: um jogo por língua.
const formats = new Map<string, Formats>()
function formatsOf(lang: string): Formats {
  let f = formats.get(lang)
  if (!f) {
    const day = { day: 'numeric', month: 'long' } as const
    f = {
      date: new Intl.DateTimeFormat(lang, { dateStyle: 'short' }),
      time: new Intl.DateTimeFormat(lang, { hour: lang.startsWith('en') ? 'numeric' : '2-digit', minute: '2-digit' }),
      full: new Intl.DateTimeFormat(lang, { dateStyle: 'long', timeStyle: 'medium' }),
      day: new Intl.DateTimeFormat(lang, day),
      weekday: new Intl.DateTimeFormat(lang, { weekday: 'long', ...day }),
      weekdayYear: new Intl.DateTimeFormat(lang, { weekday: 'long', ...day, year: 'numeric' }),
    }
    formats.set(lang, f)
  }
  return f
}

/** "14:32", ou "2:32 PM" em inglês; vazio se `at` não é uma hora. */
export function timeLabel(at: number, lang: string): string {
  return isTime(at) ? formatsOf(lang).time.format(at) : ''
}

// As listas não têm a linha divisória de dia do chat. Mantêm a data
// junto da hora, inclusive quando a conversão de UTC muda o dia.
export function localStamp(stamp: string, lang: string): string {
  const at = parseStamp(stamp)
  return isTime(at) ? formatsOf(lang).date.format(at) + ' ' + timeLabel(at, lang) : '—'
}

/** Data e hora com segundos: "22 de dezembro de 2026 às 14:32:05"; vazio se `at` não é uma hora. */
export function fullLabel(at: number, lang: string): string {
  return isTime(at) ? formatsOf(lang).full.format(at) : ''
}

/** Meia-noite (local) do dia de `at`, andando `days` dias no calendário (o horário de verão muda o tamanho do dia). */
function dayStart(at: number, days = 0): number {
  const d = new Date(at)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime()
}

/** "Hoje, 22 de dezembro", "Ontem, 21 de dezembro" ou "sábado, 19 de dezembro" (com o ano, se não for o de `now`). */
export function dayLabel(at: number, lang: string, now: number, t: TFunction): string {
  const f = formatsOf(lang)
  const day = dayStart(at)
  if (day === dayStart(now)) return t('chat.today', { date: f.day.format(at) })
  if (day === dayStart(now, -1)) return t('chat.yesterday', { date: f.day.format(at) })
  return (new Date(at).getFullYear() === new Date(now).getFullYear() ? f.weekday : f.weekdayYear).format(at)
}

/** "45 s", "9 min", "1 h 12 min": só as unidades que importam, arredondando para baixo. */
export function durationLabel(ms: number): string {
  const s = Math.floor(ms / 1000)
  if (s < 60) return `${s} s`
  const min = Math.floor(s / 60)
  if (min < 60) return `${min} min`
  return min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min / 60} h`
}

/**
 * Slash command (`/compact`), que é só o nome: os argumentos vêm à parte. O
 * `!comando` usa o mesmo tipo de item sem o `!`, e um caminho absoluto
 * (`!/bin/ls`) também começa com barra, mas tem outra.
 */
const SLASH_COMMAND = /^\/[^/]+$/

/**
 * O item abre um trecho da conversa: alguém (ou algo) pôs o agente para
 * trabalhar. O aviso de tarefa em segundo plano conta, senão a espera ociosa
 * por ela entraria na duração do turno anterior. O `!comando` não: quem o roda
 * é o Claudinei. O que entrou com o turno já andando (`midTurn`, do histórico)
 * também não: o turno é um só, e a duração dele também.
 */
function opensStretch(it: ChatItem): boolean {
  if (it.fromSubagent || it.midTurn) return false
  switch (it.kind) {
    case 'user_text': return isEditableUserText(it)
    case 'claudinei_message': return it.reason !== 'files_reverted' && it.reason !== 'conversation_rewound'
    case 'local_command': return SLASH_COMMAND.test(it.command)
    case 'task_message': case 'scheduled_message': case 'system_note': return true
    default: return false
  }
}

const timeOf = (it: ChatItem | undefined) => (isTime(it?.at) ? it.at : undefined)

/**
 * A hora de um nó da lista, para o dia: no grupo, a do primeiro item que a tem.
 * A da mensagem do meio do turno não serve: é a de quando foi mandada, e a lista
 * a mostra onde o agente a leu, que pode já ser no dia seguinte.
 */
function nodeTime(node: ChatNode): number | undefined {
  if (node.kind === 'steps' && node.open) return undefined
  const daHora = (it: ChatItem) => !it.midTurn && isTime(it.at)
  return timeOf(node.kind === 'item' ? (daHora(node.item) ? node.item : undefined) : node.items.find((x) => daHora(x.item))?.item)
}

export function dayLines(nodes: ChatNode[], fromStart: boolean): Map<number, number> {
  const days = new Map<number, number>()
  let known = fromStart
  let from = 0
  let until = 0
  nodes.forEach((node, i) => {
    const at = nodeTime(node)
    if (at === undefined || (at >= from && at < until)) return
    if (known) days.set(i, at)
    known = true
    from = dayStart(at)
    until = dayStart(at, 1)
  })
  return days
}

/**
 * As linhas de dia e as durações da conversa.
 * - `days`: índice do nó → o `at` do dia que a linha antes dele anuncia. O dia
 *   é comparado com o do último nó que o mudou: um grupo que atravessa a
 *   meia-noite não engole a troca, ela sai antes do nó seguinte. O primeiro nó
 *   com hora só ganha linha com `fromStart` (nada mais antigo falta carregar):
 *   antes disso não se sabe se o dia muda ali, e a linha que some quando a
 *   página anterior entra empurra a tela.
 * - `took`: índice do item → a duração do trecho em ms, no último texto do
 *   agente (fora os subagentes). O texto só conta depois de confirmado pelo
 *   histórico (ao vivo pode faltar o que abriu o trecho) e se é de um turno que
 *   já acabou: uma mensagem no meio do turno fecha um trecho que não acabou.
 *   `endedAt` é o fim do último turno (epoch ms), ou `Infinity` com o terminal
 *   parado. NaN é o terminal que trabalha sem esse carimbo, como na sessão nova
 *   aberta sobre uma conversa antiga: vale todo trecho que outro já fechou, e só
 *   o último, ainda aberto, fica sem.
 */
export function timeline(nodes: ChatNode[], items: ChatItem[], endedAt: number, fromStart: boolean): { days: Map<number, number>; took: Map<number, number> } {
  const days = dayLines(nodes, fromStart)
  const took = new Map<number, number>()
  let openedAt: number | undefined
  let last = -1
  const ended = endedAt + STAMP_STEP_MS
  const close = (limit: number) => {
    const end = last < 0 || keyPos(items[last].key) === undefined ? undefined : timeOf(items[last])
    if (openedAt === undefined || end === undefined) return
    if (end <= limit && end - openedAt >= MIN_TOOK_MS) took.set(last, end - openedAt)
  }
  items.forEach((it, i) => {
    if (opensStretch(it)) {
      close(Number.isNaN(ended) ? Infinity : ended)
      openedAt = timeOf(it)
      last = -1
    } else if (it.kind === 'assistant_text' && !it.fromSubagent) last = i
  })
  close(ended)
  return { days, took }
}
