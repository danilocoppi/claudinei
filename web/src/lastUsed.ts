import { parseStamp } from './coldCache'

const MINUTE = 60_000
/** Da maior unidade para a menor: vale a primeira que cabe inteira. */
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 1440 * MINUTE], ['month', 30 * 1440 * MINUTE], ['day', 1440 * MINUTE], ['hour', 60 * MINUTE], ['minute', MINUTE],
]

/**
 * Há quanto tempo foi, no idioma da tela: "há 3 dias". `iso`: a data do servidor
 * (a do SQLite, em UTC, também serve). O mínimo é 1 minuto, para um relógio
 * adiantado do servidor não virar "em 5 minutos".
 */
export function lastUsedLabel(iso: string, lang: string, now = Date.now()): string {
  const elapsed = Math.max(MINUTE, now - parseStamp(iso))
  const [unit, size] = UNITS.find(([, ms]) => elapsed >= ms) ?? UNITS[UNITS.length - 1]
  return new Intl.RelativeTimeFormat(lang, { numeric: 'always' }).format(-Math.floor(elapsed / size), unit)
}
